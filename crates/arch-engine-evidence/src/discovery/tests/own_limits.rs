//! An answer about some exports carries the limits about them, and every limit that could explain
//! why something is not in it.

use arch_engine_engine::graph::Engine;
use arch_engine_lang_rust::graph::rust::RustProvider;
use arch_engine_query::EngineQuery;
use arch_engine_types::Snapshot;
use arch_engine_types::graph::{Provider, ProviderOutput};
use serde_json::{Value, json};

use super::callers::snapshot;
use super::{EntOpts, at, ent, run, to_engine_snapshot};

/// `One` to `Seven` are written in a file that parses only in part, `Sure` is not.
const EXPORTS: &str = "pub mod broken; pub struct Sure; pub struct One; pub struct Two;
pub struct Three; pub struct Four; pub struct Five; pub struct Six; pub struct Seven;
--- src/broken.rs
fn a() { let = ; } // One Two Three Four Five Six Seven
";

fn ask(engine: &Engine, steps: Value) -> (usize, Vec<String>) {
    let answer = engine.query_all(&steps).expect("query");
    let limits = answer.limits.into_iter().map(|limit| limit.detail);
    (answer.items.len(), limits.collect())
}

#[test]
fn an_answer_carries_the_limits_of_its_own_rows() {
    let snapshot = snapshot(EXPORTS);
    let head = to_engine_snapshot(&snapshot, &Default::default());
    let code = RustProvider::new().collect(&head).expect("collect");
    let (engine, _) = run(snapshot, vec![code]);
    let index = |name: Option<&str>| {
        let mut filter = json!({"kind": "export-index"});
        if let Some(name) = name {
            filter["name"] = name.into();
        }
        json!([["extensions", filter]])
    };
    let unread = "Rust exports may be missing from this list: 1 file with";

    let (found, limits) = ask(&engine, index(Some("One")));
    assert_eq!((found, limits.len()), (1, 2), "{limits:?}");
    assert!(limits.iter().any(|l| l.contains("usingFiles for One is")));
    assert!(limits.iter().any(|l| l.contains(unread)));

    for name in ["Sure", "Absent"] {
        let (found, limits) = ask(&engine, index(Some(name)));
        assert_eq!(found, usize::from(name == "Sure"));
        assert!(
            matches!(&limits[..], [only] if only.contains(unread)),
            "{name}: {limits:?}"
        );
    }

    // A count that is too low may be why a later step drops a row.
    let counted = |bounds: Value| {
        let mut steps = index(None);
        steps.as_array_mut().unwrap().push(json!(["where", bounds]));
        ask(&engine, steps)
    };
    let (found, limits) = counted(json!({"attrs": {"usingFilesComplete": true}}));
    assert_eq!((found, limits.len()), (2, 2), "{limits:?}");
    assert!(
        limits
            .iter()
            .any(|l| l.starts_with("7 limits are about rows that a later step"))
    );
    let (found, limits) = counted(json!({"gte": {"usingFiles": 99}}));
    assert_eq!((found, limits.len()), (0, 8), "{limits:?}");
}

#[test]
fn a_count_that_is_not_exact_has_a_limit_that_says_why() {
    let named = |id, name, attrs| {
        let opts = EntOpts {
            name: Some(name),
            exported: Some(true),
            attrs,
            ..EntOpts::default()
        };
        let at = at("src/a.ts", 1, 1, 1, 9);
        ent("typescript", id, "declaration", "function", at, opts)
    };
    let code = || ProviderOutput {
        provider: "typescript".into(),
        collected: [
            "declaration",
            "relation:calls",
            "relation:constructs",
            "relation:jsx",
            "relation:references",
            "relation:type-references",
            "heritage",
        ]
        .map(str::to_string)
        .into(),
        entities: vec![
            named("ts:f", "f", None),
            named("ts:main", "main", Some(json!({"defaultExport": true}))),
        ],
        ..ProviderOutput::default()
    };
    let limits = |snapshot: Snapshot, name: &str| {
        let (engine, _) = run(snapshot, vec![code()]);
        let only = json!([["extensions", {"kind": "export-index", "name": name}]]);
        let limits = ask(&engine, only).1;
        limits
            .into_iter()
            .filter(|l| l.contains("usingFiles"))
            .collect::<Vec<_>>()
    };
    assert_eq!(limits(Snapshot::default(), "f"), [""; 0]);
    let default = limits(Snapshot::default(), "main");
    assert!(
        matches!(&default[..], [only] if only.contains("default export")),
        "{default:?}"
    );

    let mut unread = Snapshot::default();
    let entry = json!({"path": "src/big.ts", "availability": "oversize"});
    unread
        .entries
        .push(serde_json::from_value(entry).expect("entry"));
    let found = limits(unread, "f");
    assert!(
        matches!(&found[..], [only] if only.contains("src/big.ts")),
        "{found:?}"
    );
}

#[test]
fn languages_outside_the_list_are_named_where_they_have_exports() {
    let mut files = snapshot("pub struct Sure;\n");
    files
        .files
        .insert("go/a.go".into(), "func Run() {}\n".into());
    files.files.insert("a.yaml".into(), "a: 1\n".into());
    let head = to_engine_snapshot(&files, &Default::default());
    let code = RustProvider::new().collect(&head).expect("collect");
    let (engine, _) = run(files, vec![code]);
    let (found, limits) = ask(&engine, json!([["extensions", {"kind": "export-index"}]]));
    assert_eq!(found, 1);
    assert_eq!(limits, ["Exports in Go files are not listed: 1."]);
}
