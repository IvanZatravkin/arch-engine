//! Imports whose target wasn't found, in each language that records them differently.

use std::fs;

use serde_json::{Value, json};
use tempfile::tempdir;

use super::{git, run_batch};

fn rows(result: &Value) -> Vec<String> {
    let mut rows: Vec<_> = result["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| {
            let (at, attrs) = (&item["location"], &item["attrs"]);
            let target = if attrs["resolved"] == false {
                "?"
            } else {
                attrs["target"].as_str().unwrap_or("outside")
            };
            format!(
                "{}:{} {} -> {target}",
                at["file"].as_str().unwrap(),
                at["line"],
                item["name"].as_str().unwrap()
            )
        })
        .collect();
    rows.sort();
    rows
}

#[test]
fn links_return_unresolved_imports_only_when_asked() {
    let dir = tempdir().unwrap();
    let repo = dir.path();
    git(repo, &["init", "-q"]);
    for (path, text) in [
        ("tsconfig.json", "{}"),
        ("package.json", r#"{"name":"sample"}"#),
        (
            "web/a.ts",
            "import './b';\nimport './missing';\nimport 'undeclared';\n",
        ),
        ("web/b.ts", "export {};\n"),
        (
            "Cargo.toml",
            "[package]\nname = \"tide\"\nversion = \"0.1.0\"\n",
        ),
        ("src/lib.rs", "mod shore;\nmod wave;\n"),
        (
            "src/shore.rs",
            "use crate::wave::Crest;\nuse crate::gone::Foam;\n",
        ),
        ("src/wave.rs", "pub struct Crest;\n"),
        ("py/a.py", "from . import b\nfrom .missing import thing\n"),
        ("py/b.py", "x = 1\n"),
        ("py/__init__.py", ""),
    ] {
        let file = repo.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }
    git(repo, &["add", "."]);
    git(repo, &["commit", "-qm", "imports"]);
    let head = git(repo, &["rev-parse", "HEAD"]);
    let files = json!(["files", ["web/*.ts", "src/*.rs", "py/*.py"]]);
    let output = run_batch(
        repo,
        &head,
        "tsconfig.json",
        json!([
            {"id":"plain","query":[files, ["links"]]},
            {"id":"off","query":[files, ["links", {"unresolved": false}]]},
            {"id":"all","query":[files, ["links", {"unresolved": true}]]},
            {"id":"packages","query":[["packages"]]},
            {"id":"crates","query":[["packages", {"kind": "crate"}]]},
        ]),
    );
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let reply: Value = serde_json::from_slice(&output.stdout).unwrap();
    let [plain, off, all, packages, crates] = [0, 1, 2, 3, 4].map(|at| &reply["results"][at]);

    assert_eq!(
        (&plain["items"], &plain["limits"]),
        (&off["items"], &off["limits"])
    );
    assert!(rows(plain).iter().all(|row| !row.ends_with('?')));
    // A package the manifest doesn't declare is still a known package outside the project.
    assert!(rows(plain).contains(&"web/a.ts:3 undeclared -> outside".to_string()));
    let found = rows(all);
    let added: Vec<_> = found.iter().filter(|row| row.ends_with('?')).collect();
    assert_eq!(
        added,
        [
            "py/a.py:2 .missing.thing -> ?",
            "src/shore.rs:2 crate::gone::Foam -> ?",
            "web/a.ts:2 ./missing -> ?",
        ]
    );
    let known = rows(plain);
    assert!(known.contains(&"py/a.py:1 . -> py/b.py".to_string()));
    let more: Vec<_> = found
        .iter()
        .filter(|row| !row.ends_with('?') && !known.contains(row))
        .collect();
    assert_eq!(more, ["py/a.py:1 .b -> py/b.py"]);
    assert!(
        known
            .iter()
            .filter(|row| row.as_str() != "py/a.py:1 . -> py/b.py")
            .all(|row| found.contains(row))
    );

    // Without a kind the family `package` is asked for, and no language declares exactly that.
    let no_rust = |result: &Value| {
        result["limits"]
            .as_array()
            .unwrap()
            .iter()
            .any(|limit| limit["provider"] == "rust" && limit["kind"] == "not-collected")
    };
    assert!(no_rust(packages) && !no_rust(crates));
    assert_eq!(crates["items"][0]["name"], "tide");
}

#[test]
fn plain_python_imports_group_by_statement_and_target() {
    let dir = tempdir().unwrap();
    let repo = dir.path();
    git(repo, &["init", "-q"]);
    for (path, text) in [
        ("tsconfig.json", "{}"),
        ("py/__init__.py", ""),
        (
            "py/a.py",
            "from .b import K, L as M\nfrom . import b, c\nfrom os import path, sep\nimport os.path\n",
        ),
        ("py/b.py", "class K: pass\nclass L: pass\n"),
        ("py/c.py", "x = 1\n"),
    ] {
        let file = repo.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }
    git(repo, &["add", "."]);
    git(repo, &["commit", "-qm", "whole"]);
    let head = git(repo, &["rev-parse", "HEAD"]);
    let output = run_batch(
        repo,
        &head,
        "tsconfig.json",
        json!([{"id":"links","query":[["files", ["py/a.py"]], ["links"]]}]),
    );
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let reply: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(
        rows(&reply["results"][0]),
        [
            "py/a.py:1 .b -> py/b.py",
            "py/a.py:2 . -> py/b.py",
            "py/a.py:2 . -> py/c.py",
            "py/a.py:3 os -> outside",
            "py/a.py:4 os.path -> outside",
        ]
    );
}

#[test]
fn a_broken_python_import_keeps_its_name() {
    let dir = tempdir().unwrap();
    let repo = dir.path();
    git(repo, &["init", "-q"]);
    fs::create_dir(repo.join("py")).unwrap();
    for (path, text) in [
        ("tsconfig.json", "{}"),
        ("py/__init__.py", ""),
        ("py/b.py", "class K: pass\nclass L: pass\nclass b: pass\n"),
        (
            "py/a.py",
            "from .b import *\nfrom .b import K, L as M\nfrom . import b\nfrom .b import b\n\
             import py.b\nfrom py.b import K\nfrom os import path, sep\nimport os.path\n",
        ),
    ] {
        fs::write(repo.join(path), text).unwrap();
    }
    let links = || {
        let head = git(repo, &["rev-parse", "HEAD"]);
        let query = json!([{"id":"links","query":[["files", ["py/a.py"]], ["links", {"unresolved": true}]]}]);
        let output = run_batch(repo, &head, "tsconfig.json", query);
        let reply: Value = serde_json::from_slice(&output.stdout).unwrap();
        rows(&reply["results"][0])
    };
    git(repo, &["add", "."]);
    git(repo, &["commit", "-qm", "whole"]);
    let whole = links();
    git(repo, &["rm", "-q", "py/b.py"]);
    git(repo, &["commit", "-qm", "broken"]);
    let broken = links();

    let outside =
        ["7 os.path", "7 os.sep", "8 os.path"].map(|row| format!("py/a.py:{row} -> outside"));
    let local = [
        "1 .b", "2 .b.K", "2 .b.L", "3 .b", "4 .b", "5 py.b", "6 py.b.K",
    ];
    let expected = |target: fn(&str) -> &'static str| {
        let local = local.map(|row| format!("py/a.py:{row} -> {}", target(row)));
        local.into_iter().chain(outside.clone()).collect::<Vec<_>>()
    };
    assert_eq!(whole, expected(|_| "py/b.py"));
    // Python can't tell a missing `py.b` from a package that isn't installed.
    assert_eq!(
        broken,
        expected(|row| if row.contains(" py.") { "outside" } else { "?" })
    );
}
