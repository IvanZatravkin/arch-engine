//! Who calls a function, and how many files use an export, asked of small crates in
//! `callers/*.txt`. The expected places follow Rust's rules, not what the search finds today.
//!
//! `== title` starts a case. Its questions come next, then its files: text before the first
//! `--- file` line is `src/lib.rs`, and a case without a `Cargo.toml` gets `MANIFEST`.
//! `<class> callers <function> @ <its file>: <file:line of each call>`
//! `<class> users <export> @ <its file>: <files> | <note>`
//!
//! - `=` types and names are written plainly: exactly these places, and no limit.
//! - `+` exactly these places too, but something else has the name: the only limit says so.
//! - `?` the answer may be open: if one of these places is missing, a limit names it.
//! - `~` a rare pattern that the answer's basis leaves out, for the reason in the note: a place
//!   may be missing without a limit.
//!
//! A settled place that is not expected is wrong in every class. A call that Rust resolves to a
//! trait counts for the trait's own method, whichever implementation runs.

use std::collections::HashSet;

use arch_engine_engine::graph::Engine;
use arch_engine_lang_rust::graph::rust::RustProvider;
use arch_engine_query::EngineQuery;
use arch_engine_types::graph::{Provider, ProviderOutput};
use arch_engine_types::{EngineLimit, Snapshot};
use serde_json::{Value, json};

use super::{run, to_engine_snapshot};

const CASES: [&str; 4] = [
    include_str!("callers/receivers.txt"),
    include_str!("callers/traits.txt"),
    include_str!("callers/names.txt"),
    include_str!("callers/exports.txt"),
];
const MANIFEST: &str =
    "[package]\nname = \"garden\"\nedition = \"2024\"\n[dependencies]\npaste = \"1\"\n";

/// The places an answer is sure of, and the limits that say it may have missed some. A question
/// that selects nothing, or too much, gets a place that no case expects.
type Answer = (Vec<String>, Vec<String>);

pub(super) fn snapshot(files: &str) -> Snapshot {
    let mut snapshot = Snapshot::default();
    let files = format!("\n--- Cargo.toml\n{MANIFEST}\n--- src/lib.rs\n{files}");
    for (file, text) in files.split("\n--- ").filter_map(|f| f.split_once('\n')) {
        let text = format!("{text}\n");
        snapshot.files.insert(file.to_string(), text);
    }
    snapshot
}

fn details(limits: &[EngineLimit], wanted: impl Fn(&EngineLimit) -> bool) -> Vec<String> {
    let found = limits.iter().filter(|limit| wanted(limit));
    found.map(|limit| limit.detail.clone()).collect()
}

fn callers(engine: &Engine, name: &str, file: &str) -> Answer {
    let ask = |query: &Value| engine.query_all(query).expect("query");
    let select = |key: &str| json!([["files", file], ["declarations", {key: name}]]);
    let mut query = select("qualifiedName");
    if ask(&query).items.is_empty() {
        query = select("name");
    }
    let declared = ask(&query).items;
    let names: HashSet<_> = declared.iter().map(|item| &item.qualified_name).collect();
    if names.len() != 1 {
        let problem = format!("the name selects {} functions", names.len());
        return (vec![problem], vec![]);
    }
    let steps = query.as_array_mut().expect("steps");
    steps.push(json!(["sources", {"kind": "calls"}]));
    let answer = ask(&query);
    assert!(answer.basis.is_some(), "{name}: no basis");
    let places = answer.items.iter().map(|call| &call.location);
    (
        places
            .map(|at| format!("{}:{}", at.file, at.line))
            .collect(),
        details(&answer.limits, |limit| limit.kind == "unresolved-call"),
    )
}

/// The index counts files without naming them, so a count stands for the first expected ones.
fn users(index: &ProviderOutput, name: &str, file: &str, expected: &[&str]) -> Answer {
    let rows = index.entities.iter();
    let mut rows = rows.filter(|row| {
        [&row.name, &row.qualified_name]
            .into_iter()
            .flatten()
            .any(|found| found == name)
    });
    let (Some(row), None) = (rows.next(), rows.next()) else {
        return (vec!["the name selects no single export".into()], vec![]);
    };
    assert_eq!(row.location.file, file, "{name}");
    let attrs = row.attrs.as_ref().expect("attrs");
    let count = attrs["usingFiles"].as_u64().expect("usingFiles");
    let files = expected.iter().chain(std::iter::repeat(&"one too many"));
    let settled = (0..count).zip(files).map(|(_, file)| file.to_string());
    let last = name.rsplit('.').next().unwrap_or(name);
    let bound = format!("usingFiles for {last} ");
    let mut limits = details(&index.limits, |limit| limit.detail.starts_with(&bound));
    let mut settled: Vec<String> = settled.collect();
    if limits.is_empty() && attrs["usingFilesComplete"] != true {
        limits = details(&index.limits, |limit| {
            limit.detail.starts_with(HIDDEN_USERS)
        });
        if limits.is_empty() {
            settled.push("usingFilesComplete is not true, and no limit says why".into());
        }
    }
    (settled, limits)
}

/// What a limit says when the name alone is its reason.
const SAME_NAME: [&str; 3] = [
    "elsewhere, judging by the types",
    "is also the name of",
    "is a lower bound",
];

/// What a limit says instead of naming each call it may have missed.
const WITHOUT_PLACES: [&str; 2] = ["function passed on as a value", HIDDEN_USERS];
const HIDDEN_USERS: &str = "usingFiles may be incomplete";

fn named(place: &str, limits: &[String]) -> bool {
    let general = |limit: &String| WITHOUT_PLACES.iter().any(|text| limit.contains(text));
    limits.iter().any(|l| l.contains(place) || general(l))
}

fn by_name(limit: &str) -> bool {
    SAME_NAME.iter().any(|text| limit.contains(text))
}

fn fault(class: &str, expected: &[&str], (settled, limits): &Answer) -> Option<&'static str> {
    let mut missing = expected.to_vec();
    for place in settled {
        let Some(at) = missing.iter().position(|open| *open == place) else {
            return Some("a settled place is wrong");
        };
        missing.remove(at);
    }
    match class {
        "=" | "+" if !missing.is_empty() => Some("a place is missing"),
        "=" if !limits.is_empty() => Some("a limit, though nothing is open"),
        "+" if limits.is_empty() => Some("no limit, though the name is not unique"),
        "+" if !limits.iter().all(|limit| by_name(limit)) => Some("a limit for another reason"),
        "?" if !missing.iter().all(|place| named(place, limits)) => {
            Some("a place is missing, and no limit names it")
        }
        _ => None,
    }
}

/// The fault of one question, in words; `None` if the answer keeps its promise.
fn failure(line: &str, engine: &Engine, index: &ProviderOutput) -> Option<String> {
    let (question, _note) = line.split_once(" | ").unwrap_or((line, ""));
    let (asked, places) = question.split_once(" @ ").expect(line);
    let (file, places) = places.split_once(':').expect(line);
    let expected: Vec<&str> = places.split_whitespace().collect();
    let (class, asked) = asked.split_once(' ').expect(line);
    let answer = match asked.split_once(' ').expect(line) {
        ("callers", name) => callers(engine, name, file),
        ("users", name) => users(index, name, file, &expected),
        _ => panic!("unknown question: {line}"),
    };
    let fault = fault(class, &expected, &answer)?;
    let (settled, limits) = answer;
    Some(format!(
        "{line}\n  {fault}: got {settled:?}, limits {limits:?}"
    ))
}

#[test]
fn an_answer_without_a_limit_is_complete() {
    let (mut asked, mut failures) = (0, Vec::new());
    for case in CASES.iter().flat_map(|file| file[3..].split("\n== ")) {
        let (title, mut files) = case.split_once('\n').expect(case);
        let mut questions = Vec::new();
        while files.starts_with(['=', '+', '?', '~']) {
            let (question, rest) = files.split_once('\n').expect(case);
            questions.push(question);
            files = rest;
        }
        assert!(!questions.is_empty(), "no question: {title}");
        let snapshot = snapshot(files);
        let head = to_engine_snapshot(&snapshot, &Default::default());
        let code = RustProvider::new().collect(&head).expect("collect");
        let (engine, index) = run(snapshot, vec![code]);
        asked += questions.len();
        let faults = questions.iter().filter_map(|q| failure(q, &engine, &index));
        failures.extend(faults.map(|fault| format!("{title}\n  {fault}")));
    }
    let (failed, list) = (failures.len(), failures.join("\n"));
    assert!(failed == 0, "{failed} of {asked} questions fail\n{list}");
}
