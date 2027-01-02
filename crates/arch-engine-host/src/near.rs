//! What ranks the rows of a `near` step: nothing unless a query has one, words alone, or the
//! model of the folder that `arch-engine model get` fills.

use std::collections::BTreeMap;
#[cfg(feature = "meaning")]
use std::io::ErrorKind;
use std::num::NonZero;
#[cfg(feature = "meaning")]
use std::path::{Path, PathBuf};

#[cfg(feature = "meaning")]
use arch_engine_engine::sha256_hex;
use arch_engine_evidence as evidence;
#[cfg(feature = "meaning")]
use arch_engine_near::open_model;
use arch_engine_near::{Encoder, Vectors};
use arch_engine_query::asks_near;
use arch_engine_types::graph::rank::{Ask, By, Passages, Ranker, Ranking};
use serde_json::Value;

#[cfg(feature = "meaning")]
use crate::cache;
use crate::vectors;

/// The revision of the model. It names the folder of its files and that of its vectors.
const MODEL: &str = "516f4baf13dec4ddddda8631e019b5737c8bc250";
#[cfg(feature = "meaning")]
const LIBRARY: &str = "lib/libonnxruntime.so.1.23.2";
/// The model and its tokenizer, each with its SHA-256. `bin/model.mjs` fetches the same files.
#[cfg(feature = "meaning")]
const FILES: [(&str, &str); 2] = [
    (
        "model_quantized.onnx",
        "ed45870251c9f0cf656e78aab0d37a23489066df8a222bb1c8caf8a45f2cb16d",
    ),
    (
        "tokenizer.json",
        "b01c78a902aa4facb2f47f95449f48e2f7bbfea5d2472ee2f6ce92323c6f86e5",
    ),
];
/// However many processors there are. Twice as many threads save only about a fifth of the time.
const MAX_THREADS: usize = 7;
#[cfg(not(feature = "meaning"))]
const WITHOUT_MEANING: &str =
    "Ranked by words: this program is built without search by meaning. Use `arch-engine`.";

// @topic search-ranking
/// What the rankers of one run share.
pub(crate) struct Near {
    encoder: Option<Box<dyn Encoder>>,
    vectors: Box<dyn Vectors>,
    /// Why a model that is there isn't used, for the limit of a question about meaning.
    refused: Option<String>,
}

impl Near {
    // @topic search-ranking
    /// Opens what the most demanding query needs. Only ranking by meaning touches the model's
    /// folder. Evaluation reports a query that isn't valid.
    pub(crate) fn for_queries<'q>(queries: impl IntoIterator<Item = &'q Value>) -> Option<Self> {
        let families = evidence::families();
        let by = queries
            .into_iter()
            .filter_map(|query| asks_near(&families, query).ok().flatten())
            .max()?;
        let opened = match by {
            By::Words => Ok(None),
            By::Meaning => meaning_encoder(),
        };
        let (encoder, refused) = match opened {
            Ok(encoder) => (encoder, None),
            Err(why) => (None, Some(format!("The model there is {why}."))),
        };
        Some(Self {
            encoder,
            vectors: vectors::open(MODEL),
            refused,
        })
    }

    // @topic search-ranking
    pub(crate) fn ranker<'a>(
        &'a self,
        texts: &'a BTreeMap<String, String>,
    ) -> Box<dyn Ranker + 'a> {
        let ranker = arch_engine_near::ranker(
            texts,
            self.encoder.as_deref(),
            self.vectors.as_ref(),
            threads(),
        );
        #[cfg(not(feature = "meaning"))]
        let ranker: Box<dyn Ranker + 'a> = Box::new(WordsOnly(ranker));
        match &self.refused {
            Some(why) => Box::new(Refused { ranker, why }),
            None => ranker,
        }
    }
}

fn threads() -> usize {
    std::thread::available_parallelism()
        .map_or(1, NonZero::get)
        .min(MAX_THREADS)
}

/// Ranks by words and adds to the limit what is wrong with the model.
struct Refused<'a> {
    ranker: Box<dyn Ranker + 'a>,
    why: &'a str,
}

impl Ranker for Refused<'_> {
    fn source(&self, file: &str) -> Option<&str> {
        self.ranker.source(file)
    }

    fn rank(&self, ask: &Ask<'_>, items: &[Passages<'_>]) -> Ranking {
        let mut ranking = self.ranker.rank(ask, items);
        if ask.by == By::Meaning {
            let limits = ranking.limit.iter().map(String::as_str).chain([self.why]);
            ranking.limit = Some(limits.collect::<Vec<_>>().join(" "));
        }
        ranking
    }
}

/// Takes the place of the ranking by meaning that this build lacks.
#[cfg(not(feature = "meaning"))]
struct WordsOnly<'a>(Box<dyn Ranker + 'a>);

#[cfg(not(feature = "meaning"))]
impl Ranker for WordsOnly<'_> {
    fn source(&self, file: &str) -> Option<&str> {
        self.0.source(file)
    }

    fn rank(&self, ask: &Ask<'_>, items: &[Passages<'_>]) -> Ranking {
        let words = Ask {
            by: By::Words,
            ..*ask
        };
        let mut ranking = self.0.rank(&words, items);
        if ask.by == By::Meaning {
            let limits = [WITHOUT_MEANING]
                .into_iter()
                .chain(ranking.limit.as_deref());
            ranking.limit = Some(limits.collect::<Vec<_>>().join(" "));
        }
        ranking
    }
}

#[cfg(not(feature = "meaning"))]
fn meaning_encoder() -> Result<Option<Box<dyn Encoder>>, String> {
    Ok(None)
}

#[cfg(feature = "meaning")]
fn meaning_encoder() -> Result<Option<Box<dyn Encoder>>, String> {
    model_folder().map_or(Ok(None), |folder| encoder(&folder))
}

#[cfg(feature = "meaning")]
fn model_folder() -> Option<PathBuf> {
    std::env::var_os("ARCH_ENGINE_MODEL")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| Some(cache::base()?.join("models").join(MODEL)))
}

#[cfg(feature = "meaning")]
/// `None` if a file of the model is missing. The error completes "the model there is …".
fn encoder(folder: &Path) -> Result<Option<Box<dyn Encoder>>, String> {
    let folder = std::path::absolute(folder).map_err(|error| format!("unreadable ({error})"))?;
    let read = |name: &str| match std::fs::read(folder.join(name)) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("unreadable ({name}: {error})")),
    };
    let checked = |name: &str, expected: &[u8]| {
        let bytes = read(name)?;
        match &bytes {
            Some(bytes) if sha256_hex(bytes).as_bytes() != expected => {
                Err(format!("damaged ({name} doesn't match its checksum)"))
            }
            _ => Ok(bytes),
        }
    };
    let Some(checksum) = read(&format!("{LIBRARY}.sha256"))? else {
        return Ok(None);
    };
    // The library is code that runs here. The saved vectors belong to this one model and tokenizer.
    let library = checked(LIBRARY, checksum.trim_ascii())?;
    let [model, tokenizer] = FILES.map(|(name, sha256)| checked(name, sha256.as_bytes()));
    let (Some(_), Some(model), Some(tokenizer)) = (library, model?, tokenizer?) else {
        return Ok(None);
    };
    open_model(&folder.join(LIBRARY), model, &tokenizer, threads())
        .map(Some)
        .map_err(|error| format!("unusable ({error})"))
}

#[cfg(all(test, feature = "meaning"))]
mod tests {
    use super::{FILES, MODEL};

    #[test]
    fn the_checked_files_are_the_ones_that_model_get_fetches() {
        let source = include_str!("../../../bin/model.mjs");
        assert!(source.contains(&format!("MODEL_REVISION = '{MODEL}'")));
        let fetched: Vec<_> = source.split("name: '").skip(1).collect();
        assert_eq!(fetched.len(), FILES.len());
        for (entry, (name, sha256)) in fetched.iter().zip(FILES) {
            assert!(entry.starts_with(&format!("{name}'")), "{name}");
            assert!(entry.contains(&format!("sha256: '{sha256}'")), "{name}");
        }
    }
}
