use std::{
    path::Path,
    sync::{Mutex, PoisonError},
};

use arch_engine_types::graph::rank::Passages;
use ort::{
    environment::Environment,
    session::{Session, SessionInputValue},
    value::Tensor,
};

use crate::{Encoder, Piece, pieces::Cutter};

// @topic search-ranking
/// Loads the library and the tokenizer. The model itself is opened by the first `encode`, so
/// that an answer from stored vectors doesn't wait for it. One process can open one library.
/// `threads` share the one copy of the model, and a vector doesn't depend on their number.
pub fn open_model(
    library: &Path,
    model: Vec<u8>,
    tokenizer: &[u8],
    threads: usize,
) -> Result<Box<dyn Encoder>, String> {
    let cutter = Cutter::open(tokenizer, model.len())
        .map_err(|error| format!("the tokenizer can't be read: {error}"))?;
    let environment = ort::init_from(library)
        .map_err(|error| error.to_string())?
        .with_telemetry(false)
        .build()
        .map_err(|error| error.to_string())?;
    Ok(Box::new(Model {
        cutter,
        environment,
        threads,
        file_and_session: Mutex::new((model, None)),
    }))
}

struct Model {
    cutter: Cutter,
    environment: Environment,
    threads: usize,
    /// The bytes of the file are freed when the session is open. Every session holds a copy of
    /// the model and runs one text at a time, so there is one, and the threads work inside a run.
    file_and_session: Mutex<(Vec<u8>, Option<Session>)>,
}

impl Model {
    fn open(&self, file: &[u8]) -> ort::Result<Session> {
        Session::builder(&self.environment)?
            .with_intra_threads(self.threads)?
            .with_inter_threads(1)?
            .commit_from_memory(file)
    }
}

impl Encoder for Model {
    fn pieces(&self, item: &Passages<'_>) -> Vec<Piece> {
        self.cutter.pieces(item).unwrap_or_default()
    }

    fn encode(&self, piece: &Piece) -> Result<Vec<f32>, String> {
        let mut guard = self
            .file_and_session
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let (file, session) = &mut *guard;
        let session = match session {
            Some(session) => session,
            none => {
                let opened = self
                    .open(file)
                    .map_err(|error| format!("the model can't be opened: {error}"))?;
                *file = Vec::new();
                none.insert(opened)
            }
        };
        run(session, &piece.ids).map_err(|error| error.to_string())
    }
}

/// The mean of the vectors of all word pieces, at length 1. The model scales its 8-bit numbers
/// by what is in the run: a second text in it would change the vector of the first.
fn run(session: &mut Session, ids: &[u32]) -> ort::Result<Vec<f32>> {
    let names: Vec<_> = session
        .inputs()
        .iter()
        .map(|input| input.name().to_owned())
        .collect();
    let mut inputs: Vec<(String, SessionInputValue<'_>)> = Vec::new();
    for name in names {
        let numbers: Vec<i64> = match name.as_str() {
            "input_ids" => ids.iter().map(|&id| i64::from(id)).collect(),
            "token_type_ids" => vec![0; ids.len()],
            _ => vec![1; ids.len()],
        };
        let tensor = Tensor::from_array(([1, ids.len()], numbers))?;
        inputs.push((name, tensor.into()));
    }
    let outputs = session.run(inputs)?;
    let (_, rows) = outputs[0].try_extract_tensor::<f32>()?;
    let mut sum = vec![0.0; rows.len() / ids.len().max(1)];
    for row in rows.chunks_exact(sum.len().max(1)) {
        for (total, number) in sum.iter_mut().zip(row) {
            *total += number;
        }
    }
    let length = sum.iter().map(|number| number * number).sum::<f32>().sqrt();
    for number in &mut sum {
        *number /= length;
    }
    Ok(sum)
}
