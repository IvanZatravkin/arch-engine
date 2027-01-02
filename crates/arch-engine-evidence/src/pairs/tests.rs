use arch_engine_engine::to_engine_snapshot;
use arch_engine_lang_rust::graph::rust::RustProvider;
use arch_engine_types::Snapshot;
use arch_engine_types::graph::{LimitScope, Provider, ProviderOutput};
use arch_engine_types::{
    EngineEntity, EngineLimit, EngineRelation, EngineSnapshot, UncapturedEntry,
};
use serde_json::{Value, json};

use super::{FILE_PAIR, MaxCommitFiles, collect};
use crate::{ActivityCommit, ActivityDelta, Capture, SourceArgs, Supplied, file_location};

fn delta(old: Option<&str>, new: Option<&str>) -> ActivityDelta {
    let (old_path, new_path) = (old.map(Into::into), new.map(Into::into));
    ActivityDelta {
        old_path,
        new_path,
        added: Some(1),
        deleted: Some(0),
        binary: false,
    }
}

fn commit(id: &str, files: Vec<ActivityDelta>) -> ActivityCommit {
    let (author_date, commit_date) = ("2026-12-01T00:00:00Z".into(), "2026-12-01T00:00:00Z".into());
    ActivityCommit {
        id: id.into(),
        parents: vec![],
        author_date,
        commit_date,
        title: id.into(),
        files,
        lineage_only: false,
    }
}

fn provider(
    name: &str,
    files: &[&str],
    edges: &[(&str, &str)],
    limits: Vec<EngineLimit>,
) -> ProviderOutput {
    let entities = files
        .iter()
        .map(|f| EngineEntity {
            id: format!("{name}:module:{f}"),
            kind: "module".into(),
            subkind: Some("module".into()),
            provider: name.into(),
            name: Some((*f).into()),
            qualified_name: Some((*f).into()),
            exported: None,
            location: file_location(Some(f)),
            certainty: "syntax".into(),
            text: None,
            attrs: None,
        })
        .collect();
    let relations = edges
        .iter()
        .map(|(f, t)| EngineRelation {
            kind: "imports".into(),
            from: format!("{name}:module:{f}"),
            to: Some(format!("{name}:module:{t}")),
            to_text: None,
            external: None,
            site: None,
            provider: name.into(),
            location: file_location(Some(f)),
            certainty: "compiler".into(),
            resolved: true,
            attrs: None,
        })
        .collect();
    let collected = ["module", "imports"].map(str::to_owned).into();
    let universe = files.iter().map(|&f| f.into()).collect();
    ProviderOutput {
        provider: name.into(),
        entities,
        relations,
        limits,
        collected,
        universe,
        ..Default::default()
    }
}

fn run(
    files: &[&str],
    uncaptured: Vec<UncapturedEntry>,
    code: &[ProviderOutput],
    commits: &[ActivityCommit],
    max: usize,
) -> ProviderOutput {
    let head = EngineSnapshot {
        label: "head".into(),
        revision: Some("head".into()),
        files: files.iter().map(|&p| (p.into(), String::new())).collect(),
        links: Default::default(),
        directories: vec![],
        uncaptured,
        inventory: vec![],
        fingerprint: String::new(),
    };
    let given = Supplied {
        args: SourceArgs {
            max_commit_files: Some(MaxCommitFiles(max)),
            ..SourceArgs::default()
        },
        commits: Some(commits.to_vec()),
        ..Supplied::default()
    };
    collect(&Capture::of(&head, code, given.inputs()))
        .expect("collect")
        .expect("output")
}

fn pair<'a>(out: &'a ProviderOutput, l: &str, r: &str) -> &'a EngineEntity {
    out.entities
        .iter()
        .find(|e| {
            e.attrs
                .as_ref()
                .is_some_and(|a| a["left"] == l && a["right"] == r)
        })
        .unwrap_or_else(|| panic!("missing pair ({l}, {r})"))
}

fn has_gap(out: &ProviderOutput, id: &str) -> bool {
    out.limit_scopes.values().any(|s| {
        s.families.iter().any(|f| f == FILE_PAIR.kind)
            && s.subjects
                .as_deref()
                .is_some_and(|ids| ids.iter().any(|x| x == id))
    })
}

#[test]
fn measured_links_and_unknown_gaps() {
    let lim = |provider: &str, kind: &str, file: &str, rel: Option<&str>| EngineLimit {
        provider: provider.into(),
        kind: kind.into(),
        detail: kind.into(),
        location: Some(file_location(Some(file))),
        relation: rel.map(Into::into),
        ..Default::default()
    };
    let mut ts = provider(
        "typescript",
        &["src/a.ts", "src/b.ts", "src/c.ts"],
        &[("src/b.ts", "src/a.ts")],
        vec![lim(
            "typescript",
            "unresolved-import",
            "src/a.ts",
            Some("imports"),
        )],
    );
    ts.limit_scopes.insert(
        ts.limits.len(),
        LimitScope {
            families: vec!["other:family".into()],
            subjects: None,
            paths: Some(vec!["src/c.ts".into()]),
        },
    );
    ts.limits
        .push(lim("typescript", "not-collected", "src/c.ts", None));
    let rust = provider(
        "rust",
        &["src/lib.rs"],
        &[],
        vec![lim("rust", "unresolved-use", "src/lib.rs", None)],
    );
    let uncap = vec![UncapturedEntry {
        path: "src/om.ts".into(),
        kind: "file".into(),
        reason: "size-limit".into(),
    }];
    let commits = [commit(
        "c1",
        [
            "src/a.ts",
            "src/b.ts",
            "src/c.ts",
            "src/n.md",
            "src/om.ts",
            "src/lib.rs",
        ]
        .into_iter()
        .map(|p| delta(None, Some(p)))
        .collect(),
    )];
    let out = run(
        &["src/a.ts", "src/b.ts", "src/c.ts", "src/n.md", "src/lib.rs"],
        uncap,
        &[ts, rust],
        &commits,
        50,
    );
    assert!(out.collected.contains(FILE_PAIR.kind));
    let (ab, bc) = (
        pair(&out, "src/a.ts", "src/b.ts"),
        pair(&out, "src/b.ts", "src/c.ts"),
    );
    assert_eq!(
        (&ab.attrs.as_ref().unwrap()["linked"], has_gap(&out, &ab.id)),
        (&json!(true), false)
    );
    assert_eq!(
        (&bc.attrs.as_ref().unwrap()["linked"], has_gap(&out, &bc.id)),
        (&json!(false), false)
    );
    for (l, r) in [
        ("src/a.ts", "src/c.ts"),
        ("src/c.ts", "src/n.md"),
        ("src/c.ts", "src/om.ts"),
        ("src/c.ts", "src/lib.rs"),
    ] {
        let p = pair(&out, l, r);
        assert_eq!(
            (&p.attrs.as_ref().unwrap()["linked"], has_gap(&out, &p.id)),
            (&Value::Null, true),
            "({l}, {r})"
        );
    }
}

#[test]
fn cutoff_uses_original_diff_size_and_counts_once() {
    let code = [provider(
        "typescript",
        &["src/a.ts", "src/b.ts", "src/c.ts"],
        &[],
        vec![],
    )];
    let mut lineage = commit(
        "lineage",
        vec![
            delta(Some("src/a.ts"), Some("src/a.ts")),
            delta(Some("src/b.ts"), Some("src/b.ts")),
        ],
    );
    lineage.lineage_only = true;
    let commits = [
        commit(
            "c1",
            vec![
                delta(None, Some("src/a.ts")),
                delta(Some("src/a.ts"), Some("src/a.ts")),
            ],
        ),
        commit(
            "c2",
            vec![
                delta(Some("src/a.ts"), Some("src/a.ts")),
                delta(Some("src/b.ts"), Some("src/b.ts")),
                delta(Some("del.ts"), None),
            ],
        ),
        commit(
            "c3",
            vec![
                delta(Some("src/a.ts"), Some("src/a.ts")),
                delta(None, Some("src/c.ts")),
            ],
        ),
        lineage,
    ];
    let out = run(
        &["src/a.ts", "src/b.ts", "src/c.ts"],
        vec![],
        &code,
        &commits,
        2,
    );
    assert!(out.entities.iter().all(|e| {
        e.attrs
            .as_ref()
            .is_some_and(|a| a["left"] != a["right"] && a["right"] != "src/b.ts")
    }));
    let a = pair(&out, "src/a.ts", "src/c.ts").attrs.as_ref().unwrap();
    assert_eq!(
        (
            &a["common"],
            &a["leftCommits"],
            &a["rightCommits"],
            &a["leftShare"],
            &a["rightShare"]
        ),
        (&json!(1), &json!(2), &json!(1), &json!(0.5), &json!(1.0))
    );
    assert!(out.limits.iter().any(|l| l.kind == "commit-cutoff"));
}

#[test]
fn a_rust_path_written_in_full_links_a_pair_and_is_one_user() {
    for user in [
        "pub fn go() { crate::b::show(); }\n",
        "use crate::b::show;\npub fn go() { show(); crate::b::show(); }\n",
    ] {
        let mut snapshot = Snapshot::default();
        for (file, text) in [
            ("Cargo.toml", "[package]\nname = \"lamp\"\n"),
            ("src/a.rs", user),
            ("src/b.rs", "pub fn show() {}\n"),
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
        ] {
            snapshot.files.insert(file.into(), text.into());
        }
        let head = to_engine_snapshot(&snapshot, &Default::default());
        let code = [RustProvider::new().collect(&head).expect("collect")];

        let files = ["src/a.rs", "src/b.rs", "src/lib.rs"];
        let deltas = files.map(|file| delta(None, Some(file))).into();
        let out = run(&files, vec![], &code, &[commit("c1", deltas)], 50);
        let attrs = pair(&out, "src/a.rs", "src/b.rs").attrs.as_ref().unwrap();
        assert_eq!(attrs["linked"], json!(true), "{user}");

        let given = Supplied::default();
        let exports =
            (crate::discovery::SOURCE.collect)(&Capture::of(&head, &code, given.inputs()))
                .expect("collect")
                .expect("output");
        let show = exports
            .entities
            .iter()
            .find(|found| found.name.as_deref() == Some("show"));
        let attrs = show.expect("export").attrs.as_ref().unwrap();
        assert_eq!(attrs["usingFiles"], json!(1), "{user}");
    }
}
