use std::{
    cell::{Cell, RefCell},
    collections::{BTreeMap, HashMap},
    sync::atomic::{AtomicUsize, Ordering},
};

use arch_engine_types::graph::rank::{Ask, By, Passages, Ranking};

use crate::{Encoder, Piece, Vector, Vectors, ranker, words};
#[cfg(feature = "meaning")]
use crate::{open_model, pieces::Cutter};

const WHOLE_BUDGET: usize = 12_000;

/// Cuts at line ends. A vector counts the letters, so equal letters mean the same.
#[derive(Default)]
struct Letters {
    encoded: AtomicUsize,
}

impl Encoder for Letters {
    fn pieces(&self, item: &Passages<'_>) -> Vec<Piece> {
        let text = item.text.unwrap_or(&item.heading);
        (item.first_line..)
            .zip(text.lines())
            .map(|(line, text)| {
                let mut key = [0; 16];
                for (at, byte) in text.bytes().enumerate() {
                    key[at % 16] ^= byte;
                }
                key[15] ^= text.len() as u8;
                let ids = text.chars().map(u32::from).collect();
                Piece { ids, key, line }
            })
            .collect()
    }

    fn encode(&self, piece: &Piece) -> Result<Vec<f32>, String> {
        if piece.ids.contains(&u32::from('!')) {
            return Err("out of memory".into());
        }
        self.encoded.fetch_add(1, Ordering::Relaxed);
        let mut vector = vec![0.0; size_of::<Vector>()];
        for &id in &piece.ids {
            vector[id as usize] += 1.0;
        }
        let length = vector.iter().map(|n| n * n).sum::<f32>().sqrt();
        Ok(vector.iter().map(|n| n / length).collect())
    }
}

#[derive(Default)]
struct Memory {
    stored: RefCell<HashMap<[u8; 16], Vector>>,
    /// What another run stores while this one waits for its turn.
    from_others: RefCell<Vec<([u8; 16], Vector)>>,
    turns: Cell<usize>,
}

impl Vectors for Memory {
    fn get(&self, keys: &[[u8; 16]]) -> Vec<Option<Vector>> {
        let stored = self.stored.borrow();
        keys.iter().map(|key| stored.get(key).copied()).collect()
    }

    fn add(&self, new: &[([u8; 16], Vector)]) {
        self.stored.borrow_mut().extend(new.iter().copied());
    }

    fn turn(&self) -> Box<dyn std::any::Any> {
        self.turns.set(self.turns.get() + 1);
        self.add(&self.from_others.take());
        Box::new(())
    }
}

fn item<'a>(heading: &str, text: Option<&'a str>, first_line: u32) -> Passages<'a> {
    Passages {
        heading: heading.into(),
        text,
        first_line,
    }
}

fn meaning(text: &str, wait: bool) -> Ask<'_> {
    Ask {
        text,
        by: By::Meaning,
        wait,
    }
}

fn rank(
    encoder: Option<&dyn Encoder>,
    vectors: &Memory,
    ask: &Ask<'_>,
    items: &[Passages<'_>],
) -> Ranking {
    ranker(&BTreeMap::new(), encoder, vectors, 2).rank(ask, items)
}

fn scores(ranking: &Ranking) -> Vec<Option<(f32, u32)>> {
    let scores = ranking.scores.iter();
    scores
        .map(|score| score.as_ref().map(|score| (score.value, score.line)))
        .collect()
}

#[test]
fn the_best_piece_decides_and_only_changed_pieces_are_computed() {
    let (letters, memory) = (Letters::default(), Memory::default());
    let ask = meaning("ab", false);
    let mut items = [
        item("", Some("cd\nac\nba"), 7),
        item("", None, 1),
        item("", Some("cd\nac"), 1),
    ];

    let first = rank(Some(&letters), &memory, &ask, &items);
    assert_eq!(first.by, By::Meaning);
    assert_eq!(first.limit, None);
    assert_eq!(scores(&first), [Some((1.0, 9)), None, Some((0.5, 2))]);
    assert_eq!(letters.encoded.load(Ordering::Relaxed), 4);

    items[2].text = Some("cd\nabc");
    let second = rank(Some(&letters), &memory, &ask, &items);
    assert_eq!(scores(&second), [Some((1.0, 9)), None, Some((0.8165, 2))]);
    assert_eq!(letters.encoded.load(Ordering::Relaxed), 5);
}

#[test]
fn much_missing_work_is_done_only_when_asked_to_wait() {
    let (letters, memory) = (Letters::default(), Memory::default());
    let long = "a".repeat(2 * WHOLE_BUDGET);
    let items = [item("", Some(&long), 1), item("", Some("lamp"), 1)];

    let words = rank(Some(&letters), &memory, &meaning("lamp", false), &items);
    assert_eq!(words.by, By::Words);
    assert_eq!(
        words.limit.as_deref(),
        Some(
            "Ranked by words: 2 of 2 rows have no vector yet, about 17 s. Narrow the query \
             or add wait: true."
        )
    );
    assert_eq!(letters.encoded.load(Ordering::Relaxed), 0);

    let waited = rank(Some(&letters), &memory, &meaning("lamp", true), &items);
    assert_eq!((waited.by, waited.limit), (By::Meaning, None));
    assert_eq!(memory.turns.get(), 1);
    assert_eq!(letters.encoded.load(Ordering::Relaxed), 2);
}

#[test]
fn what_another_run_stored_meanwhile_is_not_computed_again() {
    let (letters, memory) = (Letters::default(), Memory::default());
    let long = "a".repeat(2 * WHOLE_BUDGET);
    let items = [item("", Some(&long), 1)];
    let key = letters.pieces(&items[0])[0].key;
    memory.from_others.replace(vec![(key, [1; 768])]);

    let ranked = rank(Some(&letters), &memory, &meaning("lamp", true), &items);

    assert_eq!(ranked.by, By::Meaning);
    assert_eq!(letters.encoded.load(Ordering::Relaxed), 1);
}

#[test]
fn without_a_usable_model_words_rank_and_the_limit_says_why() {
    let (letters, memory) = (Letters::default(), Memory::default());
    let items = [
        item("", Some("dim the lamp!"), 1),
        item("", Some("door"), 1),
    ];
    let ask = meaning("lamp", false);

    let failed = rank(Some(&letters), &memory, &ask, &items);
    let none = rank(None, &memory, &ask, &items);
    let asked = rank(
        None,
        &memory,
        &Ask {
            by: By::Words,
            ..ask
        },
        &items,
    );

    assert_eq!(
        failed.limit.as_deref(),
        Some("Ranked by words: out of memory")
    );
    assert_eq!(
        none.limit.as_deref(),
        Some(
            "Ranked by words: no model could be opened. `arch-engine model get` fetches it \
             (173 MB)."
        )
    );
    assert_eq!(asked.limit, None);
    for ranking in [&failed, &none, &asked] {
        assert_eq!(ranking.by, By::Words);
        assert_eq!(scores(ranking), scores(&asked));
    }
    assert!(
        asked.scores[0]
            .as_ref()
            .is_some_and(|score| score.value > 0.0)
    );
    assert_eq!(scores(&asked)[1], Some((0.0, 1)));
}

#[test]
fn words_come_from_names_and_the_rarest_decide_the_line() {
    let mut found = Vec::new();
    words::each_word("parseHTTPReply of the café_9x", |word| {
        found.push(word.to_owned());
    });
    assert_eq!(found, ["parse", "http", "reply", "café", "x"]);

    let memory = Memory::default();
    let items = [
        item("src/a.rs\ndraw", Some("lamp\n\nlamp shade\nshade"), 20),
        item("src/lamp.rs\ndraw", Some("door"), 5),
        item("src/c.rs\ndraw", None, 1),
    ];
    let by = By::Words;
    let ask = |text| Ask {
        text,
        by,
        wait: false,
    };
    let ranked = scores(&rank(None, &memory, &ask("where is the lampShade"), &items));
    assert_eq!(ranked[0].map(|score| score.1), Some(22));
    assert_eq!(ranked[1].map(|score| score.1), Some(5));
    assert!(ranked[0].map(|score| score.0) > ranked[1].map(|score| score.0));
    assert!(ranked[1].is_some_and(|score| score.0 > 0.0));
    assert_eq!(ranked[2], None);

    let empty = rank(None, &memory, &ask("where is it?"), &items);
    assert_eq!(scores(&empty), [None, None, None]);
    assert_eq!(
        empty.limit.as_deref(),
        Some("The question has no word to rank by.")
    );
}

/// Knows one word, `lamp` (3). Marks are 0 and 1, every other word is 2.
#[cfg(feature = "meaning")]
const TOKENIZER: &str = r#"{
    "version": "1.0", "truncation": null, "padding": null, "added_tokens": [],
    "normalizer": null, "pre_tokenizer": {"type": "WhitespaceSplit"},
    "post_processor": {"type": "RobertaProcessing", "sep": ["</s>", 1], "cls": ["<s>", 0],
        "trim_offsets": true, "add_prefix_space": false},
    "decoder": null,
    "model": {"type": "WordLevel", "vocab": {"<s>": 0, "</s>": 1, "?": 2, "lamp": 3},
        "unk_token": "?"}
}"#;

#[cfg(feature = "meaning")]
#[test]
fn a_long_text_is_cut_into_overlapping_pieces_under_its_heading() {
    let cutter = Cutter::open(TOKENIZER.as_bytes(), 10).expect("tokenizer");
    let text = "lamp\n".repeat(400);

    let pieces = cutter.pieces(&item("a.rs\nlamp", Some(&text), 11));
    let pieces = pieces.expect("pieces");
    let lines: Vec<_> = pieces.iter().map(|piece| piece.line).collect();
    assert_eq!(lines, [11, 347]);
    assert_eq!(pieces[0].ids.len(), 1 + 2 + 384 + 1);
    assert_eq!(pieces[1].ids.len(), 1 + 2 + 64 + 1);
    assert_eq!(pieces[1].ids[..4], [0, 2, 3, 3]);
    assert_eq!(pieces[1].ids.last(), Some(&1));
    assert_ne!(pieces[0].key, pieces[1].key);

    let empty = cutter.pieces(&item("lamp", Some(""), 1)).expect("pieces");
    let question = cutter.pieces(&item("lamp", None, 1)).expect("pieces");
    assert_eq!(empty[0].ids, [0, 3, 1]);
    assert_eq!(question[0].ids, [0, 3, 1]);
    assert_eq!(question[0].key, empty[0].key);

    let other_model = Cutter::open(TOKENIZER.as_bytes(), 11).expect("tokenizer");
    let same_text = other_model.pieces(&item("lamp", None, 1)).expect("pieces");
    assert_ne!(same_text[0].key, question[0].key);
}

#[cfg(feature = "meaning")]
#[test]
fn a_model_that_cannot_be_opened_is_an_error() {
    let missing = std::path::Path::new("/nowhere/libonnxruntime.so");
    let error = |tokenizer: &[u8]| open_model(missing, Vec::new(), tokenizer, 1).err();
    assert!(error(b"{}").is_some_and(|text| text.starts_with("the tokenizer can't be read")));
    assert!(error(TOKENIZER.as_bytes()).is_some());
}
