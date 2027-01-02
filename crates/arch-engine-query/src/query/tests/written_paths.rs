//! Rust paths written without a `use`, asked through the steps that follow imports.

use std::collections::BTreeMap;

use arch_engine_engine::graph::Engine;
use arch_engine_engine::graph::unavailable::collect_output;
use arch_engine_lang_rust::graph::rust::RustProvider;
use arch_engine_types::EngineSnapshot;
use arch_engine_types::graph::{ProviderOutput, SnapshotFacts};
use serde_json::{Value, json};

use super::super::{EngineQuery, QueryResult};
use super::crate_names::{LAMP, engine};

const HALL: &str = "crates/lamp-view/src/a/mod.rs";
const DOOR: &str = "crates/lamp-view/src/b.rs";
const ROOT: &str = "crates/lamp-view/src/lib.rs";
const BULB: &str = "crates/lamp-core/src/bulb.rs";
const WITH_PACKAGE: (&str, &str) = (
    "crates/lamp-view/Cargo.toml",
    "[package]\nname = \"lamp-view\"\nversion = \"0.1.0\"\nedition = \"2021\"\n[dependencies]\nlamp-core = { path = \"../lamp-core\" }\nserde_json = \"1\"\n",
);
const PACKAGES: &str =
    "Packages used by Rust files are not listed here. Ask packages(...) or sites({kind: \"use\"}).";

/// The lamp crates, with some files changed or added.
fn ask(changed: &[(&str, &str)], query: &Value) -> QueryResult {
    let kept = LAMP
        .iter()
        .filter(|(file, _)| changed.iter().all(|(other, _)| other != file));
    let files: Vec<_> = kept.chain(changed).copied().collect();
    engine(&files).query_all(query).expect("query")
}

fn files(result: &QueryResult) -> Vec<&str> {
    let files = result.items.iter();
    files.map(|item| item.location.file.as_str()).collect()
}

/// Place, path and target of each link.
fn links(result: &QueryResult) -> Vec<String> {
    let links = result.items.iter().map(|link| {
        let (at, name) = (&link.location, link.name.as_deref().unwrap_or_default());
        let target = link
            .attrs
            .as_ref()
            .and_then(|attrs| attrs["target"].as_str());
        let kind = link.subkind.as_deref().unwrap_or_default();
        let target = target.unwrap_or("outside");
        format!("{}:{} {kind} {name} -> {target}", at.line, at.column)
    });
    links.collect()
}

fn limits(result: &QueryResult) -> Vec<(&str, &str)> {
    let limits = result.limits.iter();
    limits
        .map(|limit| (limit.kind.as_str(), limit.detail.as_str()))
        .collect()
}

fn assert_complete(result: &QueryResult) {
    let limits = limits(result);
    assert!(limits.is_empty(), "{limits:?}");
}

#[test]
fn links_have_every_path_written_in_full() {
    let all = ask(&[], &json!([["files", "**/*.rs"], ["links"]]));
    assert_eq!(files(&all), [HALL, HALL, HALL]);
    assert_eq!(
        links(&all),
        [
            format!("1:31 path lamp_core::bulb::Bulb -> {BULB}"),
            format!("2:23 path crate::b::show -> {DOOR}"),
            format!("2:41 path lamp_core::bulb::lit -> {BULB}"),
        ]
    );
    assert_complete(&all);
}

#[test]
fn steps_that_follow_imports_follow_written_paths() {
    for (query, expected) in [
        (json!([["files", BULB], ["importedBy"]]), vec![HALL]),
        (json!([["files", HALL], ["imports"]]), vec![BULB, DOOR]),
        (json!([["files", HALL], ["reachable"]]), vec![BULB, DOOR]),
        (
            json!([["files", HALL], ["targets", {"kind": "imports"}]]),
            vec![BULB, DOOR],
        ),
        (
            json!([["files", DOOR], ["sources", {"kind": "imports"}]]),
            vec![HALL],
        ),
    ] {
        let result = ask(&[], &query);
        assert_eq!(files(&result), expected, "{query}");
        assert_complete(&result);
    }
}

#[test]
fn written_paths_close_a_cycle() {
    let back = "pub fn show() {}\npub fn back() -> bool { crate::a::go() }\n";
    let result = ask(&[(DOOR, back)], &json!([["files", "**/*.rs"], ["cycles"]]));
    assert_eq!(result.items.len(), 1);
    let attrs = result.items[0].attrs.as_ref().expect("attrs");
    assert_eq!(attrs["members"], json!([HALL, DOOR]));
    assert_complete(&result);
}

#[test]
fn a_path_in_a_use_and_written_out_gives_both_links() {
    let code =
        "use lamp_core::bulb::lit;\npub fn go() -> bool { lit() && lamp_core::bulb::lit() }\n";
    let result = ask(&[(HALL, code)], &json!([["files", HALL], ["links"]]));
    assert_eq!(
        links(&result),
        [
            format!("1:1 import lamp_core::bulb::lit -> {BULB}"),
            format!("2:32 path lamp_core::bulb::lit -> {BULB}"),
        ]
    );
}

#[test]
fn a_type_brought_by_a_use_adds_no_link() {
    let code = "use lamp_core::bulb::Bulb;\npub fn go() { Bulb::new(); }\n";
    let result = ask(&[(HALL, code)], &json!([["files", HALL], ["links"]]));
    let only = format!("1:1 import lamp_core::bulb::Bulb -> {BULB}");
    assert_eq!(links(&result), [only]);
    assert_complete(&result);
}

#[test]
fn a_function_of_a_type_links_the_file_of_the_type() {
    let code = "pub fn go() { lamp_core::bulb::Bulb::new(); }\n";
    let result = ask(&[(HALL, code)], &json!([["files", HALL], ["links"]]));
    let only = format!("1:15 path lamp_core::bulb::Bulb::new -> {BULB}");
    assert_eq!(links(&result), [only]);
    assert_complete(&result);
}

#[test]
fn code_behind_cfg_has_links_and_no_limit() {
    let root = "pub mod a;\npub mod b;\n#[cfg(feature = \"x\")]\npub mod c;\n";
    let hall = "pub fn go() { crate::c::on(); crate::c::off(); }\n#[cfg(feature = \"x\")]\npub fn gated() { crate::b::show(); crate::missing::go(); }\n";
    let shelf = "crates/lamp-view/src/c.rs";
    let changed = [(ROOT, root), (HALL, hall), (shelf, "pub fn on() {}\n")];
    let result = ask(&changed, &json!([["files", HALL], ["links"]]));
    assert_eq!(
        links(&result),
        [
            format!("1:15 path crate::c::on -> {shelf}"),
            format!("1:31 path crate::c::off -> {shelf}"),
            format!("3:18 path crate::b::show -> {DOOR}"),
        ]
    );
    assert_complete(&result);
}

#[test]
fn a_path_that_leads_nowhere_is_a_limit_of_its_file() {
    let changed = [(HALL, "pub fn go() { crate::missing::go() }\n")];
    let result = ask(&changed, &json!([["files", HALL], ["links"]]));
    assert!(result.items.is_empty());
    let detail = format!(
        "cannot resolve path \"crate::missing::go\" from {HALL} (missing is not a known module or item)"
    );
    assert_eq!(limits(&result), [("unresolved-use", detail.as_str())]);
    let other = ask(&changed, &json!([["files", DOOR], ["links"]]));
    assert_complete(&other);
    let declared = ask(&changed, &json!([["files", HALL], ["declarations"]]));
    assert_complete(&declared);
}

#[test]
fn only_steps_that_follow_written_paths_name_one_that_leads_nowhere() {
    let changed = [(HALL, "pub fn go() { crate::missing::go() }\n")];
    let target = json!({"kind": "use", "target": {"file": DOOR}});
    for (query, expected) in [
        (json!([["files", HALL], ["targets"]]), 0),
        (json!([["files", HALL], ["sources"]]), 0),
        (json!([["files", HALL], ["declarations"], ["targets"]]), 0),
        (
            json!([["files", HALL], ["targets", {"kind": "re-exports"}]]),
            0,
        ),
        (json!([["files", HALL], ["sites", target]]), 0),
        (
            json!([["files", HALL], ["targets", {"kind": "imports"}]]),
            1,
        ),
        (
            json!([["files", DOOR], ["sources", {"kind": "imports"}]]),
            1,
        ),
        (json!([["files", DOOR], ["importedBy"]]), 1),
    ] {
        let result = ask(&changed, &query);
        let limits = limits(&result);
        let named = limits.iter().filter(|(kind, _)| *kind == "unresolved-use");
        assert_eq!(named.count(), expected, "{query}: {limits:?}");
    }
}

#[test]
fn a_path_that_leads_nowhere_concerns_only_the_modules_that_are_followed() {
    let code = "use crate::b::show;\npub fn go() { show(); crate::missing::go() }\n";
    let back = "use crate::a::go;\npub fn show() { go(); crate::gone::x() }\n";
    let changed = [(HALL, code), (DOOR, back)];
    let (here, there) = ("crate::missing::go", "crate::gone::x");
    let (used, kind) = (
        json!(["sites", {"kind": "use"}]),
        json!({"kind": "imports"}),
    );
    for (query, rows, expected) in [
        (json!([["files", HALL], used, ["links"]]), 1, vec![]),
        (json!([["files", HALL], used, ["imports"]]), 1, vec![]),
        (json!([["files", HALL], used, ["targets", kind]]), 1, vec![]),
        (
            json!([["files", HALL], ["declarations"], ["targets", kind]]),
            0,
            vec![],
        ),
        (
            json!([["files", HALL], ["declarations"], ["sources", kind]]),
            0,
            vec![],
        ),
        (json!([["files", HALL], ["links"]]), 1, vec![here]),
        (json!([["files", HALL], ["imports"]]), 1, vec![here]),
        (json!([["files", HALL], ["targets", kind]]), 1, vec![here]),
        (
            json!([["files", HALL], ["declarations"], ["links"]]),
            1,
            vec![here],
        ),
        (
            json!([["files", HALL], ["imports"], ["imports"]]),
            1,
            vec![here, there],
        ),
    ] {
        let result = ask(&changed, &query);
        let limits = limits(&result);
        let named: Vec<_> = limits
            .iter()
            .filter(|(kind, _)| *kind == "unresolved-use")
            .filter_map(|(_, detail)| detail.split('"').nth(1))
            .collect();
        assert_eq!(named.len(), expected.len(), "{query}: {named:?}");
        assert!(expected.iter().all(|path| named.contains(path)), "{query}");
        assert_eq!(result.items.len(), rows, "{query}");
    }
}

/// A file of each language whose import, or written path, leads nowhere.
#[test]
fn default_targets_still_name_an_import_of_another_language() {
    let code = "pub fn go() { crate::missing::go() }\n";
    let snapshot = EngineSnapshot {
        label: "head".into(),
        revision: None,
        files: BTreeMap::from([("src/lib.rs".into(), code.into())]),
        links: BTreeMap::new(),
        directories: Vec::new(),
        uncaptured: Vec::new(),
        inventory: Vec::new(),
        fingerprint: String::new(),
    };
    let location = json!({"file": "src/a.ts", "line": 1, "column": 1});
    let module = json!({
        "id": "m:a", "kind": "module", "provider": "typescript", "location": location,
        "certainty": "syntax",
    });
    let gap = json!({
        "provider": "typescript", "kind": "unresolved-import", "detail": "no ./gone",
        "relation": "imports", "location": location,
    });
    let script = ProviderOutput {
        provider: "typescript".into(),
        universe: vec!["src/a.ts".into()],
        collected: ["module".into(), "imports".into()].into(),
        entities: vec![serde_json::from_value(module).expect("module")],
        limits: vec![serde_json::from_value(gap).expect("limit")],
        limit_families: BTreeMap::from([(0, vec!["imports".into()])]),
        ..ProviderOutput::default()
    };
    let outputs = vec![script, collect_output(&mut RustProvider, &snapshot)];
    let engine = Engine::new(outputs, SnapshotFacts::default());
    let named = |query: &Value| {
        let result = engine.query_all(query).expect("query");
        let found = result.limits.into_iter().map(|limit| limit.kind);
        let mut found: Vec<_> = found
            .filter(|kind| kind.starts_with("unresolved-"))
            .collect();
        found.sort();
        found
    };
    let default = named(&json!([["files", "src/*"], ["targets"]]));
    assert_eq!(default, ["unresolved-import"]);
    let imports = named(&json!([["files", "src/*"], ["targets", {"kind": "imports"}]]));
    assert_eq!(imports, ["unresolved-import", "unresolved-use"]);
}

#[test]
fn a_path_in_a_macro_that_is_not_read_is_inferred() {
    let code = "macro_rules! own { ($($t:tt)*) => {}; }\npub fn go() { own!(crate::b::show(), crate::missing::go()); }\n";
    let result = ask(&[(HALL, code)], &json!([["files", HALL], ["links"]]));
    let only = format!("2:20 path crate::b::show -> {DOOR}");
    assert_eq!(links(&result), [only]);
    assert_eq!(result.items[0].certainty, "inferred");
    let attrs = result.items[0].attrs.as_ref().expect("attrs");
    assert_eq!(attrs["inferredFrom"], "macro");
    assert_complete(&result);
}

#[test]
fn a_path_of_a_macros_caller_links_no_namesake_and_is_a_limit() {
    let code = "macro_rules! own { () => { super::b::show() }; }\n";
    let result = ask(&[(HALL, code)], &json!([["files", HALL], ["links"]]));
    assert!(result.items.is_empty());
    let detail = format!(
        "cannot resolve path \"super::b::show\" from {HALL} (`self` and `super` in a macro depend on where it is called)"
    );
    assert_eq!(limits(&result), [("unresolved-use", detail.as_str())]);
}

#[test]
fn packages_outside_of_rust_files_are_a_limit() {
    let changed = [
        WITH_PACKAGE,
        (DOOR, "use serde_json::Value;\npub fn show() {}\n"),
    ];
    let external = json!({"external": true});
    for query in [
        json!([["files", DOOR], ["imports", external]]),
        json!([["files", DOOR], ["reachable", external]]),
        json!([["packages", {"kind": "external"}], ["importedBy", external]]),
    ] {
        let result = ask(&changed, &query);
        assert!(result.items.is_empty(), "{query}");
        assert_eq!(limits(&result), [("not-collected", PACKAGES)], "{query}");
    }
    let inside = ask(&changed, &json!([["files", DOOR], ["imports"]]));
    assert_complete(&inside);
}

#[test]
fn packages_of_a_file_with_a_capital_ending_are_a_limit_too() {
    let root = "pub mod a;\npub mod b;\n#[path = \"C.RS\"]\npub mod c;\n";
    let changed = [
        (ROOT, root),
        ("crates/lamp-view/src/C.RS", "pub fn on() {}\n"),
    ];
    for step in ["imports", "reachable"] {
        let query = json!([["files", "crates/lamp-view/src/C.RS"], [step, {"external": true}]]);
        assert_eq!(
            limits(&ask(&changed, &query)),
            [("not-collected", PACKAGES)],
            "{step}"
        );
    }
}

#[test]
fn importers_of_packages_are_a_limit_wherever_there_is_rust() {
    let query = json!([["packages", {"kind": "external"}], ["importedBy", {"external": true}]]);
    let none = ask(&[], &query);
    assert!(none.items.is_empty());
    assert_eq!(limits(&none), [("not-collected", PACKAGES)]);
    let other = engine(&[("notes.txt", "")]).query_all(&query);
    assert_complete(&other.expect("query"));
}
