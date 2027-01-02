use std::collections::BTreeMap;

use arch_engine_engine::graph::Engine;
use arch_engine_engine::graph::limits::snapshot_facts;
use arch_engine_engine::graph::unavailable::collect_output;
use arch_engine_lang_rust::graph::rust::RustProvider;
use arch_engine_types::graph::{ProviderOutput, SnapshotFacts};
use arch_engine_types::{EngineEntity, EngineSnapshot};
use serde_json::json;

use super::super::{EngineQuery, QueryResult};

pub(super) const LAMP: &[(&str, &str)] = &[
    (
        "Cargo.toml",
        "[workspace]\nmembers = [\"crates/lamp-core\", \"crates/lamp-view\"]\nresolver = \"2\"\n",
    ),
    (
        "crates/lamp-view/Cargo.toml",
        "[package]\nname = \"lamp-view\"\nversion = \"0.1.0\"\nedition = \"2021\"\n[dependencies]\nlamp-core = { path = \"../lamp-core\" }\n",
    ),
    ("crates/lamp-view/src/b.rs", "pub fn show() {}\n"),
    ("crates/lamp-view/src/lib.rs", "pub mod a;\npub mod b;\n"),
    (
        "crates/lamp-view/src/a/mod.rs",
        "pub struct Holder { pub bulb: lamp_core::bulb::Bulb }\npub fn go() -> bool { crate::b::show(); lamp_core::bulb::lit() }\n",
    ),
    (
        "crates/lamp-core/Cargo.toml",
        "[package]\nname = \"lamp-core\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
    ),
    (
        "crates/lamp-core/src/bulb.rs",
        "pub struct Bulb; pub fn lit() -> bool { true }\n",
    ),
    ("crates/lamp-core/src/lib.rs", "pub mod bulb;\n"),
];

pub(super) fn engine(files: &[(&str, &str)]) -> Engine {
    let snapshot = EngineSnapshot {
        label: "head".into(),
        revision: None,
        files: files
            .iter()
            .map(|(path, text)| ((*path).to_string(), (*text).to_string()))
            .collect::<BTreeMap<_, _>>(),
        links: BTreeMap::new(),
        directories: Vec::new(),
        uncaptured: Vec::new(),
        inventory: Vec::new(),
        fingerprint: String::new(),
    };
    let outputs = vec![collect_output(&mut RustProvider, &snapshot)];
    let facts = snapshot_facts(&snapshot, &outputs);
    Engine::new(outputs, facts)
}

fn missing_details<'a>(result: &'a QueryResult, provider: &str, prefix: &str) -> Vec<&'a str> {
    result
        .limits
        .iter()
        .filter(|limit| {
            limit.provider == provider
                && limit.kind == "not-collected"
                && limit.detail.starts_with(prefix)
        })
        .map(|limit| limit.detail.as_str())
        .collect()
}

#[test]
fn files_find_a_rust_crate_written_with_an_underscore() {
    let result = engine(LAMP)
        .query_all(&json!([["files", {"crate": "lamp_view"}]]))
        .expect("files query");
    let files: Vec<_> = result
        .items
        .iter()
        .map(|item| item.location.file.as_str())
        .collect();
    assert_eq!(
        files,
        [
            "crates/lamp-view/src/a/mod.rs",
            "crates/lamp-view/src/b.rs",
            "crates/lamp-view/src/lib.rs",
        ]
    );
    assert!(missing_details(&result, "rust", "No crate is named").is_empty());
}

#[test]
fn files_report_a_missing_crate_and_the_crates_in_the_store() {
    let result = engine(LAMP)
        .query_all(&json!([["files", {"crate": "nope"}]]))
        .expect("files query");
    assert!(result.items.is_empty());
    assert_eq!(
        missing_details(&result, "rust", "No crate is named"),
        ["No crate is named \"nope\". Crates: lamp-core, lamp-view."]
    );
}

#[test]
fn packages_find_a_rust_crate_written_with_an_underscore() {
    let result = engine(LAMP)
        .query_all(&json!([["packages", {"name": "lamp_view"}]]))
        .expect("packages query");
    assert_eq!(result.items.len(), 1);
    assert_eq!(result.items[0].name.as_deref(), Some("lamp-view"));
}

#[test]
fn package_names_from_other_providers_stay_exact() {
    let package: EngineEntity = serde_json::from_value(json!({
        "id": "typescript:package:foo-bar",
        "kind": "package",
        "subkind": "npm",
        "provider": "typescript",
        "name": "foo-bar",
        "location": {"file": "node_modules/foo-bar/package.json"},
        "certainty": "syntax",
    }))
    .expect("package");
    let engine = Engine::new(
        vec![ProviderOutput {
            provider: "typescript".into(),
            entities: vec![package],
            ..ProviderOutput::default()
        }],
        SnapshotFacts::default(),
    );
    let result = engine
        .query_all(&json!([["packages", {"name": "foo_bar"}]]))
        .expect("packages query");
    assert!(result.items.is_empty());
    assert_eq!(
        missing_details(&result, "repository", "No package is named"),
        ["No package is named \"foo_bar\". Packages: foo-bar."]
    );
}

#[test]
fn missing_crate_details_show_twenty_names_and_count_the_rest() {
    let crates: Vec<_> = (0..21).map(|index| format!("crate-{index:02}")).collect();
    let members = crates
        .iter()
        .map(|name| format!("\"crates/{name}\""))
        .collect::<Vec<_>>()
        .join(", ");
    let workspace = format!("[workspace]\nmembers = [{members}]\nresolver = \"2\"\n");
    let manifests: Vec<_> = crates
        .iter()
        .map(|name| {
            (
                format!("crates/{name}/Cargo.toml"),
                format!("[package]\nname = \"{name}\"\nversion = \"0.1.0\"\nedition = \"2021\"\n"),
            )
        })
        .collect();
    let mut files = vec![("Cargo.toml", workspace.as_str())];
    files.extend(
        manifests
            .iter()
            .map(|(path, text)| (path.as_str(), text.as_str())),
    );
    let result = engine(&files)
        .query_all(&json!([["packages", {"kind": "crate", "name": "nope"}]]))
        .expect("packages query");
    let expected = format!(
        "No crate is named \"nope\". Crates: {}, ... and 1 others.",
        crates[..20].join(", ")
    );
    assert!(result.items.is_empty());
    assert_eq!(
        missing_details(&result, "rust", "No crate is named"),
        [expected.as_str()]
    );
}
