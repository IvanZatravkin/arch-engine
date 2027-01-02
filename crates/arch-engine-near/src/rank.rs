use std::{
    collections::{BTreeMap, HashMap},
    time::{Duration, Instant},
};

use arch_engine_types::graph::rank::{Ask, By, Passages, Ranker, Ranking, Score};
use rayon::prelude::*;

use crate::{Encoder, Piece, Vector, Vectors, words};

/// Word pieces a thread computes without being asked to wait, about 17 s.
const AT_ONCE: usize = 12_000;
const PER_SECOND: usize = 700;
const SAVE_EVERY: Duration = Duration::from_secs(30);

type Known = HashMap<[u8; 16], Vector>;

// @topic search-ranking
/// Ranks by meaning with `encoder`, and by words without one. `threads` is how many the encoder
/// has: the time that missing vectors take is estimated from it.
pub fn ranker<'a>(
    texts: &'a BTreeMap<String, String>,
    encoder: Option<&'a dyn Encoder>,
    vectors: &'a dyn Vectors,
    threads: usize,
) -> Box<dyn Ranker + 'a> {
    Box::new(Texts {
        texts,
        encoder,
        vectors,
        threads: threads.max(1),
    })
}

struct Texts<'a> {
    texts: &'a BTreeMap<String, String>,
    encoder: Option<&'a dyn Encoder>,
    vectors: &'a dyn Vectors,
    threads: usize,
}

impl Ranker for Texts<'_> {
    fn source(&self, file: &str) -> Option<&str> {
        self.texts.get(file).map(String::as_str)
    }

    fn rank(&self, ask: &Ask<'_>, items: &[Passages<'_>]) -> Ranking {
        if ask.by == By::Words {
            return by_words(ask, items, None);
        }
        let ranked = match self.encoder {
            Some(encoder) => self.by_meaning(encoder, ask, items),
            None => {
                Err("no model could be opened. `arch-engine model get` fetches it (173 MB).".into())
            }
        };
        match ranked {
            Ok(scores) => Ranking {
                by: By::Meaning,
                scores: rounded(scores),
                limit: None,
            },
            Err(reason) => by_words(ask, items, Some(format!("Ranked by words: {reason}"))),
        }
    }
}

fn by_words(ask: &Ask<'_>, items: &[Passages<'_>], limit: Option<String>) -> Ranking {
    let (scores, unable) = match words::rank(ask.text, items) {
        Some(scores) => (scores, None),
        None => (
            items.iter().map(|_| None).collect(),
            Some("The question has no word to rank by.".to_owned()),
        ),
    };
    let limits: Vec<_> = limit.into_iter().chain(unable).collect();
    Ranking {
        by: By::Words,
        scores: rounded(scores),
        limit: (!limits.is_empty()).then(|| limits.join(" ")),
    }
}

fn rounded(mut scores: Vec<Option<Score>>) -> Vec<Option<Score>> {
    for score in scores.iter_mut().flatten() {
        // Adding zero turns -0 into 0.
        score.value = (score.value * 10_000.0).round() / 10_000.0 + 0.0;
    }
    scores
}

impl Texts<'_> {
    /// An error says why nothing could be ranked by meaning.
    fn by_meaning(
        &self,
        encoder: &dyn Encoder,
        ask: &Ask<'_>,
        items: &[Passages<'_>],
    ) -> Result<Vec<Option<Score>>, String> {
        let readable = items.iter().filter(|item| item.text.is_some()).count();
        if readable == 0 {
            return Ok(items.iter().map(|_| None).collect());
        }
        let pieces: Vec<Vec<Piece>> = items
            .par_iter()
            .map(|item| match item.text {
                Some(_) => encoder.pieces(item),
                None => Vec::new(),
            })
            .collect();
        let question = encoder.pieces(&Passages {
            heading: ask.text.to_owned(),
            text: None,
            first_line: 1,
        });
        let cut = pieces.iter().filter(|own| !own.is_empty()).count();
        let Some(question) = question.first().filter(|_| cut == readable) else {
            return Err("a text could not be cut into word pieces.".into());
        };

        let wanted: BTreeMap<_, _> = pieces
            .iter()
            .flatten()
            .chain([question])
            .map(|piece| (piece.key, piece))
            .collect();
        let mut known = Known::new();
        let mut missing = self.look_up(wanted.into_values().collect(), &mut known);
        let long = size(&missing) > AT_ONCE * self.threads;
        if long && !ask.wait {
            let absent = pieces
                .iter()
                .filter(|own| own.iter().any(|piece| !known.contains_key(&piece.key)))
                .count();
            let time = duration(size(&missing) / self.threads / PER_SECOND);
            return Err(format!(
                "{absent} of {readable} rows have no vector yet, about {time}. Narrow the query \
                 or add wait: true."
            ));
        }
        let turn = long.then(|| self.vectors.turn());
        if turn.is_some() {
            // The run that held the turn before may have computed the same pieces.
            missing = self.look_up(missing, &mut known);
        }
        self.compute(encoder, missing, &mut known)?;
        drop(turn);

        let asked = &known[&question.key];
        Ok(pieces
            .iter()
            .map(|own| {
                own.iter()
                    .map(|piece| Score {
                        value: cosine(asked, &known[&piece.key]),
                        line: piece.line,
                    })
                    .reduce(|best, next| if next.value > best.value { next } else { best })
            })
            .collect())
    }

    /// Moves what is stored to `known` and returns the rest.
    fn look_up<'p>(&self, pieces: Vec<&'p Piece>, known: &mut Known) -> Vec<&'p Piece> {
        let keys: Vec<_> = pieces.iter().map(|piece| piece.key).collect();
        let mut missing = Vec::new();
        for (piece, vector) in pieces.into_iter().zip(self.vectors.get(&keys)) {
            match vector {
                Some(vector) => {
                    known.insert(piece.key, vector);
                }
                None => missing.push(piece),
            }
        }
        missing
    }

    /// Saves as it goes, also what was finished before an error.
    fn compute(
        &self,
        encoder: &dyn Encoder,
        missing: Vec<&Piece>,
        known: &mut Known,
    ) -> Result<(), String> {
        let mut outcome = Ok(());
        let mut new = Vec::new();
        let mut saved = Instant::now();
        for piece in missing {
            match encoder.encode(piece).and_then(|numbers| small(&numbers)) {
                Ok(vector) => new.push((piece.key, vector)),
                Err(error) => {
                    outcome = Err(error);
                    break;
                }
            }
            if saved.elapsed() >= SAVE_EVERY {
                self.vectors.add(&new);
                known.extend(new.drain(..));
                saved = Instant::now();
            }
        }
        if !new.is_empty() {
            self.vectors.add(&new);
            known.extend(new);
        }
        outcome
    }
}

fn size(pieces: &[&Piece]) -> usize {
    pieces.iter().map(|piece| piece.ids.len()).sum()
}

fn duration(seconds: usize) -> String {
    if seconds < 90 {
        format!("{seconds} s")
    } else {
        format!("{} min", (seconds + 30) / 60)
    }
}

/// 8 bits a number. Expects a vector of length 1.
fn small(numbers: &[f32]) -> Result<Vector, String> {
    let all: &[f32; size_of::<Vector>()] = numbers
        .try_into()
        .map_err(|_| format!("the model gave {} numbers for a text.", numbers.len()))?;
    if all.iter().any(|number| !number.is_finite()) {
        return Err("the model gave a vector that is not a number.".into());
    }
    Ok(all.map(|number| (number * 127.0).round().clamp(-127.0, 127.0) as i8))
}

fn cosine(a: &Vector, b: &Vector) -> f32 {
    let product = |a: &Vector, b: &Vector| -> i32 {
        a.iter()
            .zip(b)
            .map(|(&a, &b)| i32::from(a) * i32::from(b))
            .sum()
    };
    let lengths = (product(a, a) as f32 * product(b, b) as f32).sqrt();
    if lengths == 0.0 {
        0.0
    } else {
        product(a, b) as f32 / lengths
    }
}
