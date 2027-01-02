use std::rc::Rc;

use arch_engine_engine::to_engine_snapshot;
use arch_engine_types::graph::ProviderOutput;
use arch_engine_types::{EngineEntity, Snapshot};
use serde_json::{Value, json};

use super::super::{Capture, SourceArgs, Supplied};
use super::{CoverageInput, Family, PYTHON, PYTHON_TESTS, SOURCE};
use crate::Demand;

const FILE: &str = "pkg/box.py";
const CODE: &str = "def scale(x):\n    if x:\n        x = 1\n    return x\nclass Box:\n    def crop(self):\n        return 1\ndef twice(): pass\ndef twice(): pass\n";

fn function(id: &str, qualified: &str, line: u32, end: u32) -> EngineEntity {
    serde_json::from_value(json!({
        "id": id, "provider": "python", "kind": "declaration", "subkind": "function",
        "name": qualified, "qualifiedName": qualified, "certainty": "syntax",
        "location": {"file": FILE, "line": line, "column": 1, "endLine": end, "endColumn": 9}
    }))
    .unwrap()
}

fn report(functions: Value) -> Value {
    json!({"meta": {"format": 3}, "files": {FILE: {"functions": functions}}})
}

fn with_contexts(mut report: Value) -> Value {
    let test = "tests/test_box.py::test_scale|run";
    report["files"][FILE]["contexts"] = json!({"2": [test], "3": [test]});
    report
}

fn lines(executed: &[u32], missing: &[u32]) -> Value {
    json!({"executed_lines": executed, "missing_lines": missing})
}

fn run(revision: &str, json: Value, demand: Option<&Demand>) -> ProviderOutput {
    let head = to_engine_snapshot(
        &Snapshot {
            revision: Some("rev1".into()),
            files: [(FILE.into(), CODE.into())].into_iter().collect(),
            ..Snapshot::default()
        },
        &Default::default(),
    );
    let code = ProviderOutput {
        provider: "python".into(),
        entities: vec![
            function("py:scale", "scale", 1, 4),
            function("py:crop", "Box.crop", 6, 7),
            function("py:first", "twice", 8, 8),
            function("py:second", "twice", 9, 9),
        ],
        ..ProviderOutput::default()
    };
    let given = Supplied {
        args: SourceArgs {
            python_coverage: Some(CoverageInput {
                path: "coverage.json".into(),
                root: "/repo".into(),
                revision: revision.into(),
            }),
            ..SourceArgs::default()
        },
        files: [("coverage.json".into(), Ok(Rc::new(json)))]
            .into_iter()
            .collect(),
        ..Supplied::default()
    };
    let mut capture = Capture::of(&head, std::slice::from_ref(&code), given.inputs());
    capture.demand = demand;
    (SOURCE.collect)(&capture).unwrap().unwrap()
}

fn rows(output: &ProviderOutput) -> Vec<(&str, &Value)> {
    output
        .entities
        .iter()
        .map(|e| (e.id.as_str(), e.attrs.as_ref().unwrap()))
        .collect()
}

fn details(output: &ProviderOutput) -> Vec<&str> {
    output.limits.iter().map(|l| l.detail.as_str()).collect()
}

#[test]
fn counts_lines_and_tests_of_a_function() {
    let output = run(
        "rev1",
        with_contexts(report(json!({
            "": lines(&[1], &[]),
            "scale": lines(&[2, 3], &[4]),
        }))),
        None,
    );
    assert_eq!(
        rows(&output),
        [
            (
                "python-coverage-by-function:py:scale",
                &json!({"joinKey": "py:scale", "coveredLines": 2, "missingLines": 1})
            ),
            (
                "python-tests-by-function:py:scale",
                &json!({"joinKey": "py:scale", "testCount": 1, "tests": ["tests/test_box.py::test_scale"]})
            ),
        ]
    );
    assert_eq!(details(&output), Vec::<&str>::new());
}

#[test]
fn all_lines_missed_is_zero_and_no_lines_is_no_value() {
    let only = Demand(vec![PYTHON]);
    let output = run(
        "rev1",
        report(json!({"scale": lines(&[], &[2, 3]), "Box.crop": lines(&[], &[])})),
        Some(&only),
    );
    assert_eq!(
        rows(&output),
        [(
            "python-coverage-by-function:py:scale",
            &json!({"joinKey": "py:scale", "coveredLines": 0, "missingLines": 2})
        )]
    );
    assert_eq!(
        details(&output),
        ["No measured lines for Box.crop in pkg/box.py."]
    );
}

#[test]
fn doubtful_entries_give_limits_and_good_rows_stay() {
    let mut json = report(json!({
        "Box.crop": lines(&[6], &[6]),
        "gone": lines(&[2], &[]),
        "scale": lines(&[2], &[]),
        "twice": lines(&[10], &[]),
    }));
    json["files"]["/repo/pkg/absent.py"] = json!({"functions": {}});
    json["files"]["../outside.py"] = json!({"functions": {}});
    let only = Demand(vec![PYTHON]);
    let output = run("rev1", json, Some(&only));
    assert_eq!(
        rows(&output),
        [(
            "python-coverage-by-function:py:scale",
            &json!({"joinKey": "py:scale", "coveredLines": 1, "missingLines": 0})
        )]
    );
    let mut found = details(&output);
    found.sort_unstable();
    assert_eq!(
        found,
        [
            "Coverage path ../outside.py is outside root /repo.",
            "Coverage path pkg/absent.py is not in captured sources.",
            "Lines are reported both run and missed for Box.crop in pkg/box.py.",
            "gone in pkg/box.py is not exactly one captured Python function.",
            "twice in pkg/box.py is not exactly one captured Python function.",
        ]
    );
}

#[test]
fn two_entries_for_one_file_give_no_row() {
    let mut json = report(json!({"scale": lines(&[2], &[])}));
    json["files"]["/repo/pkg/box.py"] = json["files"][FILE].clone();
    let only = Demand(vec![PYTHON]);
    let output = run("rev1", json, Some(&only));
    assert!(output.entities.is_empty());
    assert_eq!(
        details(&output),
        ["Several coverage entries name pkg/box.py."]
    );
}

#[test]
fn another_format_or_revision_gives_one_limit_and_no_rows() {
    let mut old = report(json!({"scale": lines(&[2], &[])}));
    old["meta"]["format"] = json!(2);
    let output = run("rev1", old, None);
    assert!(output.entities.is_empty() && output.collected.is_empty());
    assert_eq!(
        details(&output),
        ["coverage.json is not a coverage.py JSON report of format 3."]
    );
    let stale = run("rev0", report(json!({})), None);
    assert!(stale.entities.is_empty() && stale.collected.is_empty());
    assert_eq!(
        details(&stale),
        ["Coverage revision rev0 for Python coverage does not match head revision rev1."]
    );
}

#[test]
fn tests_asked_alone_give_only_test_rows() {
    let only = Demand(vec![PYTHON_TESTS]);
    let json = with_contexts(report(json!({"scale": lines(&[2, 3], &[4])})));
    let output = run("rev1", json, Some(&only));
    let ids: Vec<&str> = rows(&output).into_iter().map(|(id, _)| id).collect();
    assert_eq!(ids, ["python-tests-by-function:py:scale"]);
    assert_eq!(output.collected.len(), 1);
}

#[test]
fn a_file_without_contexts_gives_one_limit_for_its_tests() {
    let output = run(
        "rev1",
        report(json!({"scale": lines(&[2], &[]), "Box.crop": lines(&[6], &[])})),
        None,
    );
    let mut ids: Vec<&str> = rows(&output).into_iter().map(|(id, _)| id).collect();
    ids.sort_unstable();
    assert_eq!(
        ids,
        [
            "python-coverage-by-function:py:crop",
            "python-coverage-by-function:py:scale"
        ]
    );
    assert_eq!(
        details(&output),
        [
            "The coverage of pkg/box.py holds no test contexts; record them with pytest --cov-context=test and export with coverage json --show-contexts."
        ]
    );
}

/// The attributes of each row, and the limits.
fn measured(family: Family, functions: Value, contexts: Value) -> (Value, Vec<String>) {
    let mut json = report(functions);
    json["files"][FILE]["contexts"] = contexts;
    let output = run("rev1", json, Some(&Demand(vec![family])));
    let rows = rows(&output).into_iter().map(|(_, attrs)| attrs.clone());
    let limits = details(&output).into_iter().map(str::to_string);
    (rows.collect(), limits.collect())
}

#[test]
fn lines_outside_the_function_are_never_its_own() {
    let limit = "Lines outside the captured function are reported for scale in pkg/box.py.";
    for family in [PYTHON, PYTHON_TESTS] {
        let functions = json!({"scale": lines(&[7], &[])});
        let found = measured(family, functions, json!({"7": ["test_crop|run"]}));
        assert_eq!(found, (json!([]), vec![limit.to_string()]));
    }
}

#[test]
fn excluded_lines_count_neither_as_covered_nor_for_a_test() {
    let covered = json!({"joinKey": "py:scale", "coveredLines": 1, "missingLines": 0});
    let tests = json!({"joinKey": "py:scale", "testCount": 1, "tests": ["test_core"]});
    for (family, attrs) in [(PYTHON, covered), (PYTHON_TESTS, tests)] {
        let mut scale = lines(&[2, 3], &[]);
        scale["excluded_lines"] = json!([3]);
        let contexts = json!({"2": ["test_core|run"], "3": ["test_other|run"]});
        let found = measured(family, json!({"scale": scale}), contexts);
        assert_eq!(found, (json!([attrs]), vec![]));
    }
}

#[test]
fn zero_tests_need_a_record_of_every_line() {
    let crop = json!({"joinKey": "py:crop", "testCount": 0, "tests": []});
    let scale = json!({"joinKey": "py:scale", "testCount": 1, "tests": ["test_a"]});
    for (contexts, rows, lines_without) in [
        (json!({}), json!([]), 3),
        (
            json!({"2": ["test_a|run"], "7": [""]}),
            json!([scale, crop]),
            1,
        ),
    ] {
        let functions = json!({"scale": lines(&[2, 3], &[]), "Box.crop": lines(&[7], &[])});
        let limit = format!(
            "{lines_without} executed lines of functions in pkg/box.py have no record of contexts; the tests listed may be incomplete."
        );
        let found = measured(PYTHON_TESTS, functions, contexts);
        assert_eq!(found, (rows, vec![limit]));
    }
}

#[test]
fn a_function_with_records_of_fixtures_and_of_no_test_has_no_count() {
    let functions = json!({"scale": lines(&[2], &[]), "Box.crop": lines(&[7], &[])});
    let contexts = json!({"2": ["test_a|setup", "test_a|run"], "7": ["test_a|setup", ""]});
    let scale = json!({"joinKey": "py:scale", "testCount": 1, "tests": ["test_a"]});
    let limit = "Python functions with records of setup or teardown and none that names a test: 1. No test is listed for them.";
    let found = measured(PYTHON_TESTS, functions, contexts);
    assert_eq!(found, (json!([scale]), vec![limit.to_string()]));
}
