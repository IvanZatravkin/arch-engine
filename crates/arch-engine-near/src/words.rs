//! Ranking by the words that a question and a text share (BM25), weighted by how rare they are
//! in the selection.

use std::collections::HashMap;

use arch_engine_types::graph::rank::{Passages, Score};
use rayon::prelude::*;

const SATURATION: f64 = 1.2;
const LENGTH_SHARE: f64 = 0.75;

/// None if the question has no word to rank by. A text that shares none has the score 0.
pub(crate) fn rank(question: &str, items: &[Passages<'_>]) -> Option<Vec<Option<Score>>> {
    let mut terms = HashMap::new();
    each_word(question, |word| {
        let next = terms.len();
        terms.entry(word.to_owned()).or_insert(next);
    });
    if terms.is_empty() {
        return None;
    }
    let counted: Vec<_> = items
        .par_iter()
        .map(|item| item.text.map(|text| Counted::of(item, text, &terms)))
        .collect();
    let texts = counted.iter().flatten().count() as f64;
    let words: usize = counted.iter().flatten().map(|text| text.words).sum();
    let average = words as f64 / texts;
    let weights: Vec<_> = (0..terms.len())
        .map(|term| {
            let having = counted.iter().flatten().filter(|t| t.counts[term] > 0);
            ((texts + 1.0) / (having.count() as f64 + 0.5)).ln()
        })
        .collect();
    Some(
        counted
            .iter()
            .zip(items)
            .map(|(text, item)| {
                text.as_ref().map(|text| Score {
                    value: text.score(&weights, average) as f32,
                    line: text.best_line(&weights).unwrap_or(item.first_line),
                })
            })
            .collect(),
    )
}

struct Counted {
    words: usize,
    /// By term of the question.
    counts: Vec<u32>,
    /// Lines of the text with the terms they contain, in the text's order.
    lines: Vec<(u32, Vec<usize>)>,
}

impl Counted {
    fn of(item: &Passages<'_>, text: &str, terms: &HashMap<String, usize>) -> Self {
        let mut counted = Self {
            words: 0,
            counts: vec![0; terms.len()],
            lines: Vec::new(),
        };
        counted.add(&item.heading, terms);
        for (number, line) in (item.first_line..).zip(text.lines()) {
            let found = counted.add(line, terms);
            if !found.is_empty() {
                counted.lines.push((number, found));
            }
        }
        counted
    }

    fn add(&mut self, text: &str, terms: &HashMap<String, usize>) -> Vec<usize> {
        let mut found = Vec::new();
        each_word(text, |word| {
            self.words += 1;
            if let Some(&term) = terms.get(word) {
                self.counts[term] += 1;
                if !found.contains(&term) {
                    found.push(term);
                }
            }
        });
        found
    }

    fn score(&self, weights: &[f64], average: f64) -> f64 {
        let length = 1.0 - LENGTH_SHARE + LENGTH_SHARE * self.words as f64 / average;
        weights
            .iter()
            .zip(&self.counts)
            .filter(|&(_, &count)| count > 0)
            .map(|(weight, &count)| {
                let count = f64::from(count);
                weight * count * (SATURATION + 1.0) / (count + SATURATION * length)
            })
            .sum()
    }

    /// The first of the lines whose terms weigh most.
    fn best_line(&self, weights: &[f64]) -> Option<u32> {
        let weighed = self.lines.iter().map(|(line, terms)| {
            let weight: f64 = terms.iter().map(|&term| weights[term]).sum();
            (*line, weight)
        });
        weighed
            .reduce(|best, next| if next.1 > best.1 { next } else { best })
            .map(|(line, _)| line)
    }
}

/// Runs of letters in lower case. `parseHTTPReply` gives parse, http and reply.
pub(crate) fn each_word(text: &str, mut found: impl FnMut(&str)) {
    let mut word = String::new();
    let mut before = ' ';
    let mut rest = text.chars().peekable();
    while let Some(letter) = rest.next() {
        let starts = letter.is_uppercase()
            && (before.is_lowercase()
                || before.is_uppercase() && rest.peek().is_some_and(|next| next.is_lowercase()));
        if starts || !letter.is_alphabetic() {
            finish(&mut word, &mut found);
        }
        if letter.is_alphabetic() {
            word.extend(letter.to_lowercase());
        }
        before = letter;
    }
    finish(&mut word, &mut found);
}

fn finish(word: &mut String, found: &mut impl FnMut(&str)) {
    if !word.is_empty() && !is_common(word) {
        found(word);
    }
    word.clear();
}

fn is_common(word: &str) -> bool {
    matches!(
        word,
        "a" | "across"
            | "already"
            | "an"
            | "and"
            | "are"
            | "at"
            | "be"
            | "before"
            | "by"
            | "can"
            | "do"
            | "does"
            | "during"
            | "even"
            | "for"
            | "from"
            | "has"
            | "have"
            | "how"
            | "i"
            | "if"
            | "in"
            | "is"
            | "it"
            | "its"
            | "just"
            | "of"
            | "on"
            | "or"
            | "our"
            | "s"
            | "something"
            | "t"
            | "that"
            | "the"
            | "there"
            | "this"
            | "to"
            | "us"
            | "we"
            | "what"
            | "where"
            | "which"
            | "why"
            | "with"
            | "without"
    )
}
