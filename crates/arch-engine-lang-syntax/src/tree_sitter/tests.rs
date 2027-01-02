//! Expected values are arch-engine 0.2.5's own provider output for the same captured files.

use std::collections::BTreeMap;

use arch_engine_types::{EngineSnapshot, UncapturedEntry};
use serde_json::{Map, Value, json};

use super::TreeSitterProvider;
use arch_engine_types::graph::{Provider, ProviderOutput};
use arch_engine_types::languages::language_by_id;

fn texts(value: &Value) -> BTreeMap<String, String> {
    serde_json::from_value(value.clone()).expect("string map")
}

fn snapshot(input: &Value) -> EngineSnapshot {
    let field = |entry: &Value, name: &str| entry[name].as_str().expect(name).to_string();
    EngineSnapshot {
        label: String::new(),
        revision: None,
        files: texts(&input["files"]),
        links: texts(&input["links"]),
        directories: Vec::new(),
        uncaptured: input["uncaptured"]
            .as_array()
            .expect("uncaptured")
            .iter()
            .map(|entry| UncapturedEntry {
                path: field(entry, "path"),
                kind: field(entry, "kind"),
                reason: field(entry, "reason"),
            })
            .collect(),
        inventory: Vec::new(),
        fingerprint: String::new(),
    }
}

fn recorded(output: ProviderOutput) -> Value {
    let families: Map<String, Value> = output
        .limit_families
        .iter()
        .map(|(index, families)| (index.to_string(), json!(families)))
        .collect();
    let scopes: Map<String, Value> = output
        .limit_scopes
        .iter()
        .map(|(index, scope)| {
            let mut value = Map::new();
            value.insert("families".into(), json!(scope.families));
            if let Some(subjects) = &scope.subjects {
                value.insert("subjects".into(), json!(subjects));
            }
            (index.to_string(), Value::Object(value))
        })
        .collect();
    json!({
        "provider": output.provider,
        "entities": output.entities,
        "relations": output.relations,
        "limits": output.limits,
        "limitFamilies": families,
        "limitScopes": scopes,
        "collected": output.collected,
        "universe": output.universe,
    })
}

/// Takes out what import relations say beyond the recorded rows: place, `definitions`, `open`, `aliases`.
fn take_bindings(actual: &mut Value) -> Vec<Value> {
    let mut taken = Vec::new();
    for relation in actual["relations"].as_array_mut().expect("relations") {
        let at = &relation["location"];
        let place = format!("{}:{}", at["file"].as_str().expect("file"), at["line"]);
        let Some(attrs) = relation.get_mut("attrs").and_then(Value::as_object_mut) else {
            continue;
        };
        let added = ["definitions", "open", "aliases"].map(|key| attrs.remove(key));
        if added.iter().any(Option::is_some) {
            let [definitions, open, aliases] = added;
            taken.push(json!([place, definitions, open, aliases]));
        }
    }
    taken
}

/// Takes out `valueKind`, which the recorded rows lack: place and kind.
fn take_value_kinds(actual: &mut Value) -> Vec<Value> {
    let mut taken = Vec::new();
    for entity in actual["entities"].as_array_mut().expect("entities") {
        let attrs = entity.get_mut("attrs").and_then(Value::as_object_mut);
        let Some((kind, empty)) =
            attrs.and_then(|attrs| Some((attrs.remove("valueKind")?, attrs.is_empty())))
        else {
            continue;
        };
        let at = &entity["location"];
        taken.push(json!([
            format!("{}:{}", at["file"].as_str().expect("file"), at["line"]),
            kind
        ]));
        if empty {
            entity.as_object_mut().expect("entity").remove("attrs");
        }
    }
    taken
}

/// Compares row by row so a failure names the first difference. Returns what `take_bindings` and
/// `take_value_kinds` took out.
fn assert_matches(case: &str) -> (Vec<Value>, Vec<Value>) {
    let case: Value = serde_json::from_str(case).expect("recorded case");
    let language = case["language"]
        .as_str()
        .and_then(language_by_id)
        .and_then(|entry| entry.tree_sitter)
        .expect("registered tree-sitter language");
    let output = TreeSitterProvider::new(language)
        .collect(&snapshot(&case["input"]))
        .expect("collection");
    let mut actual = recorded(output);
    let taken = (take_bindings(&mut actual), take_value_kinds(&mut actual));
    let expected = &case["output"];
    for part in ["universe", "entities", "relations", "limits"] {
        let rows = |value: &Value| value[part].as_array().cloned().unwrap_or_default();
        let (actual, expected) = (rows(&actual), rows(expected));
        for (index, (a, e)) in actual.iter().zip(&expected).enumerate() {
            assert_eq!(a, e, "{part}[{index}]");
        }
        assert_eq!(actual.len(), expected.len(), "{part} count");
    }
    assert_eq!(&actual, expected);
    taken
}

#[test]
fn python_entities_imports_and_calls_match_arch_engine() {
    let (bindings, kinds) = assert_matches(include_str!("testdata/python.json"));
    let engine = "python:declaration:app/core.py#Engine@4:1";
    let run = "python:declaration:app/core.py#run@9:1";
    let helper = "python:declaration:app/util.py#helper@1:1";
    let tool = "python:declaration:tools/tool.py#t@1:1";
    let expected = json!([
        ["app/__init__.py:1", null, ["*"], null],
        ["app/__init__.py:2", {"Engine": engine}, null, null],
        ["app/cond.py:6", null, ["helper"], null],
        ["app/imports.py:7", null, null, {"uu": "util"}],
        ["app/imports.py:7", {"Engine": engine}, null, null],
        ["app/imports.py:8", {"run": run, "Engine": engine}, null, {"go": "run", "E": "Engine"}],
        ["app/imports.py:13", {"helper": helper}, null, null],
        ["app/imports.py:55", {"helper": helper}, null, null],
        ["app/reexport.py:1", {"helper": helper}, null, null],
        ["app/shadow.py:2", null, ["*"], null],
        ["tools/run.py:2", {"t": tool}, null, null],
    ]);
    assert_eq!(json!(bindings), expected);
    let places = [
        "all.py:1",
        "app/core.py:1",
        "app/core.py:2",
        "app/core.py:3",
        "app/util.py:4",
        "other/scripts_only.py:1",
    ];
    assert_eq!(json!(kinds), json!(places.map(|place| [place, "value"])));
}

#[test]
fn go_packages_and_receiver_methods_match_arch_engine() {
    let taken = assert_matches(include_str!("testdata/go.json"));
    assert_eq!(taken, (Vec::new(), Vec::new()));
}

#[test]
fn ruby_containers_and_sites_match_arch_engine() {
    let taken = assert_matches(include_str!("testdata/ruby.json"));
    assert_eq!(taken, (Vec::new(), Vec::new()));
}
