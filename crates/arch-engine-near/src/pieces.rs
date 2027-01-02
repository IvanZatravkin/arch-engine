use arch_engine_types::graph::rank::Passages;
use sha2::{Digest, Sha256};
use tokenizers::{Result, Tokenizer};

use crate::Piece;

/// What decides a vector besides the word pieces. A change of any of them needs new vectors.
const REVISION: &str = "jina-embeddings-v2-base-code 516f4baf13dec4ddddda8631e019b5737c8bc250";
const RUNTIME: &str = "onnxruntime 1.23.2";
const RULE: &str = "text rule 1";

const BODY: usize = 384;
const OVERLAP: usize = 48;
const HEAD: usize = 253;

pub(crate) struct Cutter {
    tokenizer: Tokenizer,
    around: [u32; 2],
    /// The start of every key.
    origin: Sha256,
}

impl Cutter {
    /// `model_bytes` tells another export of the same model apart, such as the one with full
    /// precision.
    pub(crate) fn open(tokenizer: &[u8], model_bytes: usize) -> Result<Self> {
        let mut tokenizer = Tokenizer::from_bytes(tokenizer)?;
        tokenizer.with_truncation(None)?;
        tokenizer.with_padding(None);
        let empty = tokenizer.encode("", true)?;
        let around: [u32; 2] = empty
            .get_ids()
            .try_into()
            .map_err(|_| "no marks for the start and the end of a text")?;
        let origin = Sha256::new()
            .chain_update(format!("{REVISION}\n{RUNTIME}\n{RULE}\n"))
            .chain_update((model_bytes as u64).to_le_bytes());
        Ok(Self {
            tokenizer,
            around,
            origin,
        })
    }

    /// The heading stands before every piece of the text. Without a text, the heading is the
    /// only piece: a question is cut that way.
    pub(crate) fn pieces(&self, item: &Passages<'_>) -> Result<Vec<Piece>> {
        let Some(text) = item.text else {
            let head = self.tokenizer.encode(item.heading.as_str(), false)?;
            return Ok(vec![self.piece(
                first(head.get_ids()),
                &[],
                item.first_line,
            )]);
        };
        let head = self
            .tokenizer
            .encode(format!("{}\n", item.heading), false)?;
        let head = first(head.get_ids());
        let body = self.tokenizer.encode(text, false)?;
        let (ids, offsets) = (body.get_ids(), body.get_offsets());
        let bytes = text.as_bytes();
        let (mut line, mut counted) = (item.first_line, 0);
        let starts = (0..ids.len().saturating_sub(OVERLAP).max(1)).step_by(BODY - OVERLAP);
        Ok(starts
            .map(|from| {
                let at = offsets.get(from).map_or(0, |offset| offset.0);
                let blank = bytes[at..]
                    .iter()
                    .position(|byte| !byte.is_ascii_whitespace());
                let at = (at + blank.unwrap_or(0)).max(counted);
                line += bytes[counted..at].iter().filter(|&&b| b == b'\n').count() as u32;
                counted = at;
                self.piece(head, &ids[from..ids.len().min(from + BODY)], line)
            })
            .collect())
    }

    fn piece(&self, head: &[u32], body: &[u32], line: u32) -> Piece {
        let [start, end] = self.around;
        let ids = [&[start][..], head, body, &[end]].concat();
        let mut digest = self.origin.clone();
        for id in &ids {
            digest.update(id.to_le_bytes());
        }
        let digest = digest.finalize();
        Piece {
            ids,
            key: std::array::from_fn(|i| digest[i]),
            line,
        }
    }
}

fn first(ids: &[u32]) -> &[u32] {
    &ids[..ids.len().min(HEAD)]
}
