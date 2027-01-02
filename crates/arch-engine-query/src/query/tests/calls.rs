//! Limits on a `sources` answer for calls the relations cannot settle. Each row names the asked
//! function and the unresolved-call limits its answer must carry, in order.

use arch_engine_engine::graph::Engine;
use arch_engine_types::graph::{ProviderOutput, SnapshotFacts};
use serde_json::{Value, json};

use super::super::EngineQuery;
use super::parsed;
use crate::attach::TEST_FAMILIES;

type Graph = (Vec<Value>, Vec<Value>);

/// A declaration or a site in src/a.ts; `qualified` is the name the answer gives it.
fn entity(kind: &str, id: &str, name: &str, qualified: &str, line: u32) -> Value {
    json!({
        "id": id, "kind": kind, "provider": "typescript", "name": name, "qualifiedName": qualified,
        "location": {"file": "src/a.ts", "line": line, "column": 1}, "certainty": "syntax",
    })
}

/// A relation placed at `line`; `from` is a site, or the module for an unread name.
fn rel(kind: &str, from: &str, to: Option<&str>, resolved: bool, line: u32, attrs: Value) -> Value {
    json!({
        "kind": kind, "from": from, "to": to, "toText": "lift", "provider": "typescript",
        "location": {"file": "src/a.ts", "line": line, "column": 5}, "certainty": "syntax",
        "resolved": resolved, "attrs": attrs,
    })
}

fn open_call(attrs: Value) -> Graph {
    let lift = entity("declaration", "d:lift", "lift", "lift", 1);
    let site = entity("site", "s:1", "lift", "lift", 10);
    (
        vec![lift, site],
        vec![rel("calls", "s:1", None, false, 10, attrs)],
    )
}

/// Each line holds one unread name of the module: a relation that is not resolved.
fn module_call(attrs: Value, lines: &[u32]) -> Graph {
    let lift = entity("declaration", "d:lift", "lift", "lift", 1);
    let calls = lines
        .iter()
        .map(|&line| rel("calls", "m:a", None, false, line, attrs.clone()))
        .collect();
    (vec![lift], calls)
}

/// `Viewport.lift` implements the trait method `shape_lift`. One caller goes through the trait,
/// another calls `Viewport.lift` directly.
fn trait_graph() -> Graph {
    let nodes = vec![
        entity("declaration", "d:lift", "lift", "Viewport.lift", 1),
        entity("declaration", "d:shape_lift", "shape_lift", "shape_lift", 2),
        entity("site", "s:2", "lift", "lift", 12),
        entity("site", "s:3", "lift", "lift", 20),
    ];
    let links = vec![
        rel(
            "overrides",
            "d:lift",
            Some("d:shape_lift"),
            true,
            1,
            Value::Null,
        ),
        rel(
            "calls",
            "s:2",
            Some("d:shape_lift"),
            true,
            12,
            json!({"via": "trait"}),
        ),
        rel("calls", "s:3", Some("d:lift"), true, 20, Value::Null),
    ];
    (nodes, links)
}

/// `Pair.eq` implements `PartialEq::eq`, which lives outside the repository.
fn outside_impl() -> Graph {
    let eq = entity("declaration", "d:eq", "eq", "Pair.eq", 1);
    let link = json!({
        "kind": "overrides", "from": "d:eq", "provider": "typescript", "toText": "PartialEq::eq",
        "external": true, "resolved": true, "certainty": "syntax",
        "location": {"file": "src/a.ts", "line": 1, "column": 1},
    });
    (vec![eq], vec![link])
}

/// Runs `files`, `declarations` and `sources` over the graph; returns the unresolved-call limits.
fn sources_limits(graph: Graph, asked: &str) -> Vec<String> {
    let module = json!({
        "id": "m:a", "kind": "module", "provider": "typescript",
        "location": {"file": "src/a.ts"}, "certainty": "syntax",
    });
    let mut entities = vec![module];
    entities.extend(graph.0);
    let contained = entities[1..].iter().map(|entity| {
        let id = entity["id"].as_str().unwrap_or_default();
        rel("contains", "m:a", Some(id), true, 1, Value::Null)
    });
    let relations: Vec<Value> = contained.chain(graph.1).collect();
    let output = ProviderOutput {
        provider: "typescript".into(),
        universe: vec!["src/a.ts".into()],
        collected: ["module", "declaration", "calls"]
            .into_iter()
            .map(str::to_string)
            .collect(),
        entities: entities.iter().map(parsed).collect(),
        relations: relations.iter().map(parsed).collect(),
        ..ProviderOutput::default()
    };
    let engine = Engine::new(vec![output], SnapshotFacts::default()).with_families(TEST_FAMILIES);
    let query = json!([
        ["files", "src/a.ts"],
        ["declarations", {"name": asked}],
        ["sources", {"kind": "calls"}]
    ]);
    let result = engine.query_all(&query).expect("query");
    result
        .limits
        .iter()
        .filter(|limit| limit.kind == "unresolved-call")
        .map(|limit| limit.detail.clone())
        .collect()
}

/// An open call of the asked function, named by `callee` and listing `candidates`.
fn open(callee: &str, candidates: Option<Value>) -> Graph {
    let mut attrs = json!({"reason": "dispatch", "calleeName": callee});
    if let Some(candidates) = candidates {
        attrs["candidates"] = candidates;
    }
    open_call(attrs)
}

#[test]
fn sources_limits_follow_candidates_traits_and_language_constructs() {
    let refused = "refused 1 call site that may reach the target (dispatch 1)";
    let cases: Vec<(&str, &str, Graph, Vec<&str>)> = vec![
        (
            "candidates name another",
            "lift",
            open("lift", Some(json!(["d:other"]))),
            vec![],
        ),
        (
            "candidates name the asked",
            "lift",
            open("lift", Some(json!(["d:lift"]))),
            vec![refused],
        ),
        (
            "candidates are empty",
            "lift",
            open("lift", Some(json!([]))),
            vec![],
        ),
        (
            "no candidates, other callee",
            "lift",
            open("other", None),
            vec![],
        ),
        (
            "no candidates, same callee",
            "lift",
            open("lift", None),
            vec![refused],
        ),
        (
            "unread names count by place",
            "lift",
            module_call(
                json!({"reason": "unread-macro", "candidates": ["d:lift"]}),
                &[3, 4],
            ),
            vec![
                "refused 2 places that may reach the target (name in a macro that was not read 2)",
            ],
        ),
        (
            "function passed as a value",
            "lift",
            module_call(json!({"reason": "value", "candidates": ["d:lift"]}), &[5]),
            vec!["refused 1 place that may reach the target (function passed on as a value 1)"],
        ),
        (
            "implementation reached through its trait",
            "lift",
            trait_graph(),
            vec!["found 1 call site that may reach the target (through a trait method 1)"],
        ),
        (
            "implementation of an outside trait",
            "eq",
            outside_impl(),
            vec!["may run Pair.eq through `==` and `!=`, which makes no call in the text"],
        ),
    ];
    for (name, asked, graph, expected) in cases {
        let details = sources_limits(graph, asked);
        assert_eq!(details.len(), expected.len(), "{name}: {details:?}");
        for (detail, fragment) in details.iter().zip(expected.iter()) {
            assert!(detail.contains(*fragment), "{name}: {detail}");
        }
    }
}
