use std::collections::HashSet;

use arch_engine_types::graph::ProviderOutput;
use arch_engine_types::{EngineEntity, EngineSnapshot};
use serde_json::{Value, json};

use super::SOURCE;
use crate::{ActivityCommit, ActivityDelta, Capture, Demand, Supplied, pairs::MaxCommitFiles};

fn delta(old: Option<&str>, new: Option<&str>, lines: Option<(u64, u64)>) -> ActivityDelta {
    ActivityDelta {
        old_path: old.map(Into::into),
        new_path: new.map(Into::into),
        added: lines.map(|l| l.0),
        deleted: lines.map(|l| l.1),
        binary: lines.is_none(),
    }
}

fn commit(id: &str, parent: &str, files: Vec<ActivityDelta>) -> ActivityCommit {
    ActivityCommit {
        id: id.into(),
        lineage_only: false,
        parents: vec![parent.into()],
        author_date: String::new(),
        commit_date: String::new(),
        title: id.into(),
        files,
    }
}

fn head() -> EngineSnapshot {
    let mut head = arch_engine_engine::to_engine_snapshot(&Default::default(), &Default::default());
    head.files = ["kept.rs", "moved.rs", "again.rs", "logo.png"]
        .map(|path| (path.into(), String::new()))
        .into_iter()
        .collect();
    head
}

fn collect(kinds: &[&str], max: usize, commits: Vec<ActivityCommit>) -> ProviderOutput {
    let head = head();
    let mut given = Supplied {
        commits: Some(commits),
        ..Supplied::default()
    };
    given.args.max_commit_files = Some(MaxCommitFiles::try_from(max).unwrap());
    let queries: Vec<Value> = kinds
        .iter()
        .map(|kind| json!([["extensions", {"kind": kind}]]))
        .collect();
    let demand = Demand::for_queries(&queries);
    let mut capture = Capture::of(&head, &[], given.inputs());
    capture.demand = Some(&demand);
    let out = (SOURCE.collect)(&capture).unwrap().unwrap();
    SOURCE
        .validate(&out, &capture, &Default::default(), &mut HashSet::new())
        .unwrap();
    out
}

fn rows<'a>(out: &'a ProviderOutput, kind: &str) -> Vec<&'a EngineEntity> {
    out.entities
        .iter()
        .filter(|row| row.subkind.as_deref() == Some(kind))
        .collect()
}

#[test]
fn a_landing_is_excluded_only_above_the_limit() {
    let file = |name| delta(None, Some(name), Some((1, 0)));
    let out = collect(
        &["git-commit-files"],
        2,
        vec![
            commit("at", "base", vec![file("kept.rs"), file("moved.rs")]),
            commit(
                "above",
                "at",
                vec![file("again.rs"), file("logo.png"), file("x.rs")],
            ),
        ],
    );
    let attrs: Vec<_> = rows(&out, "git-commit-files")
        .iter()
        .map(|row| row.attrs.clone().unwrap())
        .collect();
    assert_eq!(
        attrs,
        [
            json!({"joinKey": "git-commit:at", "historyMode": "landings", "firstParent": "base",
                "touched": 2, "maxCommitFiles": 2, "pairExcluded": false}),
            json!({"joinKey": "git-commit:above", "historyMode": "landings", "firstParent": "at",
                "touched": 3, "maxCommitFiles": 2, "pairExcluded": true,
                "reason": "This commit changes 3 files, more than the limit of 2, so the pair statistics leave it out."}),
        ]
    );
    assert!(rows(&out, "git-path-change").is_empty() && out.limits.is_empty());
}

#[test]
fn each_changed_path_keeps_its_status_and_only_todays_file() {
    let out = collect(
        &["git-path-change"],
        50,
        vec![
            commit(
                "one",
                "base",
                vec![
                    delta(Some("again.rs"), Some("again.rs"), Some((4, 1))),
                    delta(Some("first.rs"), Some("moved.rs"), Some((2, 2))),
                ],
            ),
            commit(
                "two",
                "one",
                vec![delta(Some("again.rs"), None, Some((0, 9)))],
            ),
            commit(
                "three",
                "two",
                vec![
                    delta(None, Some("again.rs"), Some((5, 0))),
                    delta(Some("logo.png"), Some("logo.png"), None),
                ],
            ),
        ],
    );
    let found: Vec<_> = rows(&out, "git-path-change")
        .iter()
        .map(|row| {
            let a = row.attrs.as_ref().unwrap();
            let values = ["sha", "status", "oldPath", "newPath", "headPath", "added"];
            (
                row.location.file.as_str(),
                values.map(|key| a.get(key).cloned()),
            )
        })
        .collect();
    let s = |text: &str| Some(json!(text));
    let n = |lines: u64| Some(json!(lines));
    let old = || s("again.rs");
    assert_eq!(
        found,
        [
            ("", [s("one"), s("M"), old(), old(), None, n(4)]),
            (
                "moved.rs",
                [
                    s("one"),
                    s("R"),
                    s("first.rs"),
                    s("moved.rs"),
                    s("moved.rs"),
                    n(2)
                ]
            ),
            ("", [s("two"), s("D"), old(), None, None, n(0)]),
            ("again.rs", [s("three"), s("A"), None, old(), old(), n(5)]),
            (
                "logo.png",
                [
                    s("three"),
                    s("M"),
                    s("logo.png"),
                    s("logo.png"),
                    s("logo.png"),
                    None
                ]
            ),
        ]
    );
    assert!(rows(&out, "git-commit-files").is_empty());
    let scope = &out.limit_scopes[&0];
    assert_eq!(
        scope.subjects.as_deref().unwrap(),
        ["git-path-change:one:0", "git-path-change:two:0"]
    );
    assert_eq!(
        out.limits.len(),
        2,
        "one for the places, one for the binary counts"
    );
}
