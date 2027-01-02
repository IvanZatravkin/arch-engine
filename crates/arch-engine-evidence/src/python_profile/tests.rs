use std::rc::Rc;

use arch_engine_engine::to_engine_snapshot;
use arch_engine_types::graph::ProviderOutput;
use arch_engine_types::{EngineEntity, Snapshot};
use serde_json::{Value, json};

use super::super::coverage::CoverageInput;
use super::super::{Capture, SourceArgs, Supplied};
use super::SOURCE;

const FILE: &str = "src.py";

fn function(id: &str, name: &str, start: u32, end: u32) -> EngineEntity {
    serde_json::from_value(json!({
        "id": id, "provider": "python", "kind": "declaration", "subkind": "function",
        "name": name, "qualifiedName": name, "certainty": "syntax",
        "location": {"file": FILE, "line": start, "column": 1, "endLine": end + 1, "endColumn": 1}
    }))
    .unwrap()
}

fn run(text: &str, revision: &str, ambiguous: bool) -> ProviderOutput {
    let head = to_engine_snapshot(
        &Snapshot {
            revision: Some("rev1".into()),
            files: [(FILE.into(), "def outer():\n    pass\n".into())]
                .into_iter()
                .collect(),
            ..Snapshot::default()
        },
        &Default::default(),
    );
    let mut entities = vec![
        function("py:outer", "outer", 1, 10),
        function("py:inner", "inner", 3, 5),
        function("py:plain", "plain", 12, 14),
    ];
    if ambiguous {
        entities.extend([
            function("py:same-a", "same", 20, 23),
            function("py:same-b", "same", 20, 23),
        ]);
    }
    let code = ProviderOutput {
        provider: "python".into(),
        entities,
        ..ProviderOutput::default()
    };
    let given = Supplied {
        args: SourceArgs {
            python_profile: Some(CoverageInput {
                path: "profile.txt".into(),
                root: "/repo".into(),
                revision: revision.into(),
            }),
            ..SourceArgs::default()
        },
        texts: [("profile.txt".into(), Ok(Rc::<str>::from(text)))]
            .into_iter()
            .collect(),
        ..Supplied::default()
    };
    (SOURCE.collect)(&Capture::of(
        &head,
        std::slice::from_ref(&code),
        given.inputs(),
    ))
    .unwrap()
    .unwrap()
}

fn rows(output: &ProviderOutput) -> Vec<(&str, Value)> {
    output
        .entities
        .iter()
        .map(|entity| (entity.id.as_str(), entity.attrs.clone().unwrap()))
        .collect()
}

fn details(output: &ProviderOutput) -> Vec<&str> {
    output
        .limits
        .iter()
        .map(|limit| limit.detail.as_str())
        .collect()
}

fn speedscope() -> String {
    serde_json::to_string(&json!({
        "$schema": "https://www.speedscope.app/file-format-schema.json",
        "shared": {"frames": [
            {"name": "outer", "file": "src.py", "line": 2},
            {"name": "inner", "file": "src.py", "line": 4},
            {"name": "plain", "file": "/repo/src.py", "line": 12},
            {"name": "library", "file": "/outside/lib.py", "line": 7}
        ]},
        "profiles": [{
            "type": "sampled",
            "samples": [[0], [0, 1], [2], [3]],
            "weights": [40, 30, 20, 10]
        }]
    }))
    .unwrap()
}

#[test]
fn speedscope_and_raw_count_the_same_four_leaf_samples() {
    let raw = run(
        "outer (src.py:2) 1\nouter (src.py:4);inner (src.py:4) 1\nplain (src.py:12) 1\nlibrary (/outside/lib.py:7) 1\n",
        "rev1",
        false,
    );
    let speed = run(&speedscope(), "rev1", false);
    let expected = vec![
        (
            "python-profile-by-function:py:inner",
            json!({"joinKey": "py:inner", "samples": 1, "totalSamples": 4, "unattributedSamples": 1}),
        ),
        (
            "python-profile-by-function:py:outer",
            json!({"joinKey": "py:outer", "samples": 1, "totalSamples": 4, "unattributedSamples": 1}),
        ),
        (
            "python-profile-by-function:py:plain",
            json!({"joinKey": "py:plain", "samples": 1, "totalSamples": 4, "unattributedSamples": 1}),
        ),
    ];
    assert_eq!(rows(&raw), expected);
    assert_eq!(rows(&speed), expected);
    assert_eq!(
        details(&raw),
        ["1 of 4 Python profile samples belong to no one captured function."]
    );
    assert_eq!(details(&speed), details(&raw));
}

#[test]
fn native_leaf_is_not_charged_to_its_python_parent() {
    let output = run(
        "outer (src.py:4);inner (src.py:4) 3\nouter (src.py:4);native 2\n",
        "rev1",
        false,
    );
    assert_eq!(
        rows(&output),
        [(
            "python-profile-by-function:py:inner",
            json!({"joinKey": "py:inner", "samples": 3, "totalSamples": 5, "unattributedSamples": 2}),
        )]
    );
    assert_eq!(
        details(&output),
        ["2 of 5 Python profile samples belong to no one captured function."]
    );
}

#[test]
fn duplicate_names_at_one_line_are_unattributed() {
    let output = run("same (src.py:21) 2\n", "rev1", true);
    assert!(output.entities.is_empty());
    assert_eq!(
        details(&output),
        ["2 of 2 Python profile samples belong to no one captured function."]
    );
}

#[test]
fn evented_profiles_are_named_as_unmeasured() {
    let text = serde_json::to_string(&json!({
        "$schema": "https://www.speedscope.app/file-format-schema.json",
        "shared": {"frames": []},
        "profiles": [{"type": "evented", "events": []}]
    }))
    .unwrap();
    let output = run(&text, "rev1", false);
    assert!(output.entities.is_empty());
    assert_eq!(
        details(&output),
        ["Python profile type evented is not sampled and was not counted."]
    );
}

#[test]
fn raw_lines_without_a_count_add_no_sample() {
    let output = run(
        "Thread 0x0001 (most recent call first):\nouter (src.py:2)\nouter (src.py:2) 2\n",
        "rev1",
        false,
    );
    assert_eq!(
        rows(&output),
        [(
            "python-profile-by-function:py:outer",
            json!({"joinKey": "py:outer", "samples": 2, "totalSamples": 2, "unattributedSamples": 0}),
        )]
    );
    assert_eq!(
        details(&output),
        ["Lines of the Python profile without a sample count, left out of every number: 2."]
    );
    // The limit is about every file, so `attach` must not drop it for the files it joins.
    assert!(
        output
            .limit_scopes
            .values()
            .all(|scope| scope.paths.is_none())
    );
}

#[test]
fn a_nested_function_gets_its_own_samples_and_the_outer_one_the_rest() {
    let output = run(
        "outer (src.py:3);inner (src.py:3) 1\nouter (src.py:3) 4\nouter (src.py:6) 2\n",
        "rev1",
        false,
    );
    let samples = |id: &str| {
        let row = output.entities.iter().find(|row| row.id.ends_with(id));
        row.expect("row").attrs.as_ref().expect("attrs")["samples"].clone()
    };
    assert_eq!((samples("inner"), samples("outer")), (json!(1), json!(6)));
}

#[test]
fn stale_revision_returns_a_limit_without_rows() {
    let output = run("outer (src.py:2) 1\n", "old-rev", false);
    assert!(output.entities.is_empty() && output.collected.is_empty());
    assert_eq!(
        details(&output),
        ["Coverage revision old-rev for Python profile does not match head revision rev1."]
    );
}
