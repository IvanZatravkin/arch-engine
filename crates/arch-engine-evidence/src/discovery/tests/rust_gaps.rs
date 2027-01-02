use arch_engine_query::EngineQuery;
use arch_engine_types::Snapshot;
use arch_engine_types::graph::ProviderOutput;
use serde_json::json;

use super::{EntOpts, RelOpts, at, ent, rel, run};

fn module(id: &str, file: &str) -> arch_engine_types::EngineEntity {
    ent(
        "rust",
        id,
        "module",
        "file",
        at(file, 1, 1, 1, 1),
        EntOpts {
            name: Some(file),
            ..EntOpts::default()
        },
    )
}

fn rust_gap_entities() -> Vec<arch_engine_types::EngineEntity> {
    vec![
        module("rs:m:types", "src/types.rs"),
        module("rs:m:parent", "src/parent.rs"),
        module("rs:m:child", "src/parent/child.rs"),
        module("rs:m:barrel", "src/barrel.rs"),
        module("rs:m:direct", "src/direct.rs"),
        module("rs:m:alias", "src/alias.rs"),
        module("rs:m:std_user", "src/std_user.rs"),
        ent(
            "rust",
            "rs:d:widget",
            "declaration",
            "class",
            at("src/types.rs", 1, 1, 1, 18),
            EntOpts {
                name: Some("Widget"),
                exported: Some(true),
                ..EntOpts::default()
            },
        ),
        ent(
            "rust",
            "rs:d:error",
            "declaration",
            "class",
            at("src/types.rs", 2, 1, 2, 17),
            EntOpts {
                name: Some("Error"),
                exported: Some(true),
                ..EntOpts::default()
            },
        ),
        ent(
            "rust",
            "rs:s:use_widget",
            "site",
            "use",
            at("src/parent.rs", 1, 1, 1, 25),
            EntOpts {
                text: Some("crate::types::Widget"),
                attrs: Some(json!({"resolution": "local"})),
                ..EntOpts::default()
            },
        ),
        ent(
            "rust",
            "rs:s:gadget",
            "site",
            "use",
            at("src/barrel.rs", 1, 1, 1, 35),
            EntOpts {
                attrs: Some(json!({
                    "resolution": "local",
                    "targetPath": "crate::types::Widget",
                    "renamedTo": "Gadget"
                })),
                ..EntOpts::default()
            },
        ),
        ent(
            "rust",
            "rs:s:glob",
            "site",
            "use",
            at("src/parent/child.rs", 1, 1, 1, 13),
            EntOpts {
                text: Some("super::*"),
                attrs: Some(json!({"resolution": "local"})),
                ..EntOpts::default()
            },
        ),
    ]
}

fn may_use(from: &str, file: &str, path: &str) -> arch_engine_types::EngineRelation {
    let at = at(file, 1, 1, 1, 1);
    arch_engine_types::EngineRelation {
        to_text: Some(path.into()),
        ..rel(
            "rust",
            "uses-name",
            from,
            None,
            false,
            at,
            RelOpts::default(),
        )
    }
}

fn rust_gap_fixture() -> ProviderOutput {
    ProviderOutput {
        provider: "rust".into(),
        collected: [
            "module",
            "declaration",
            "imports",
            "relation:calls",
            "site:use",
        ]
        .map(str::to_string)
        .into(),
        entities: rust_gap_entities(),
        relations: vec![
            rel(
                "rust",
                "imports",
                "rs:m:parent",
                Some("rs:m:types"),
                true,
                at("src/parent.rs", 1, 1, 1, 25),
                RelOpts {
                    site: Some("rs:s:use_widget"),
                    attrs: Some(json!({"targetFile": "src/types.rs", "targetName": "Widget"})),
                    ..RelOpts::default()
                },
            ),
            rel(
                "rust",
                "re-exports",
                "rs:m:child",
                Some("rs:m:parent"),
                true,
                at("src/parent/child.rs", 1, 1, 1, 13),
                RelOpts {
                    site: Some("rs:s:glob"),
                    attrs: Some(json!({"targetFile": "src/parent.rs"})),
                    ..RelOpts::default()
                },
            ),
            rel(
                "rust",
                "re-exports",
                "rs:m:barrel",
                Some("rs:m:types"),
                true,
                at("src/barrel.rs", 1, 1, 1, 35),
                RelOpts {
                    attrs: Some(json!({
                        "targetFile": "src/types.rs",
                        "targetName": "Widget",
                        "alias": "Gadget"
                    })),
                    ..RelOpts::default()
                },
            ),
            may_use("rs:m:child", "src/parent/child.rs", "Widget"),
            may_use("rs:m:direct", "src/direct.rs", "types::Widget"),
            may_use("rs:m:alias", "src/alias.rs", "barrel::Gadget"),
            may_use("rs:m:std_user", "src/std_user.rs", "Error"),
        ]
        .into(),
        ..ProviderOutput::default()
    }
}

#[test]
fn an_open_name_reports_the_exports_it_may_mean_through_a_rename() {
    let (engine, _) = run(Snapshot::default(), vec![rust_gap_fixture()]);
    let result = engine
        .query_all(&json!([["extensions", {"kind": "export-index"}]]))
        .unwrap();
    let widget = result
        .items
        .iter()
        .find(|item| item.name.as_deref() == Some("Widget"))
        .unwrap()
        .attrs
        .as_ref()
        .unwrap();
    assert_eq!(widget["usingFiles"].as_u64(), Some(1));
    let details: Vec<&str> = result
        .limits
        .iter()
        .filter(|limit| limit.provider == "export-discovery")
        .map(|limit| limit.detail.as_str())
        .collect();
    assert!(
        details.iter().any(|d| d.contains("Widget")
            && d.contains("src/parent/child.rs")
            && d.contains("src/direct.rs")
            && d.contains("src/alias.rs")),
        "expected a gap that names a plain name, a path and a renamed one, got: {details:?}"
    );
    assert!(
        !details
            .iter()
            .any(|d| d.contains("Widget") && d.contains("src/std_user.rs")),
        "another name is no use of Widget: {details:?}"
    );
}
