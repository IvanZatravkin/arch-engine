//! Who uses a public Python definition, and which places the answer leaves open.

use arch_engine_lang_syntax::tree_sitter::TreeSitterProvider;
use arch_engine_types::Snapshot;
use arch_engine_types::graph::{Provider, ProviderOutput};
use arch_engine_types::languages::TreeSitterLanguage;
use serde_json::{Value, json};

use super::{run, to_engine_snapshot};

const PACKAGE: [(&str, &str); 2] = [
    ("app/__init__.py", "from .core import score\n"),
    (
        "app/core.py",
        "def score(x):\n    return x\n\nclass Base:\n    pass\n",
    ),
];

fn snapshot(files: &[(&str, &str)]) -> Snapshot {
    let files = PACKAGE.iter().chain(files);
    Snapshot {
        files: files
            .map(|(file, text)| (file.to_string(), text.to_string()))
            .collect(),
        ..Snapshot::default()
    }
}

fn read(snapshot: &Snapshot) -> ProviderOutput {
    TreeSitterProvider::new(TreeSitterLanguage::Python)
        .collect(&to_engine_snapshot(snapshot, &Default::default()))
        .expect("collect")
}

/// What the index says about one definition, and every limit about counts.
fn users(snapshot: Snapshot, code: ProviderOutput, file: &str, name: &str) -> (Value, Vec<String>) {
    let (_, index) = run(snapshot, vec![code]);
    let mut rows = index.entities.iter();
    let row = rows
        .find(|row| row.location.file == file && row.name.as_deref() == Some(name))
        .expect("row");
    let mut attrs = row.attrs.clone().expect("attrs");
    attrs.as_object_mut().expect("object").remove("joinKey");
    let limits = index.limits.into_iter().map(|limit| limit.detail);
    (attrs, limits.filter(|l| l.contains("usingFiles")).collect())
}

#[test]
fn a_python_user_is_a_file_that_calls_the_definition_or_imports_its_name() {
    let snapshot = snapshot(&[
        (
            "main.py",
            "from app import score\n\nscore(1)\nprint(score(2))\n",
        ),
        ("plugin.py", "from app import score as rate\nprint(rate)\n"),
        ("whole.py", "import app.core\nprint(app.core.Other)\n"),
        ("other.py", "def score():\n    pass\n\nscore()\n"),
        (
            "game.py",
            "class Game:\n    def score(self):\n        return self.score()\n",
        ),
    ]);
    let code = read(&snapshot);
    let ask = |file, name| users(snapshot.clone(), code.clone(), file, name);
    let expected = json!({
        "usingFiles": 2,
        "userFiles": ["main.py", "plugin.py"],
        "callLines": {"main.py": [3, 4]},
        "reexportedIn": ["app/__init__.py"],
        "usingFilesComplete": true,
    });
    assert_eq!(ask("app/core.py", "score"), (expected, vec![]));
    let unused =
        json!({"usingFiles": 0, "userFiles": [], "callLines": {}, "usingFilesComplete": true});
    assert_eq!(ask("app/core.py", "Base"), (unused.clone(), vec![]));
    assert_eq!(ask("other.py", "score"), (unused, vec![]));
}

#[test]
fn a_package_that_uses_what_it_imports_is_a_user() {
    let user = json!([["lib/__init__.py"], ["app/__init__.py"], true]);
    let passes_on = json!([[], ["app/__init__.py", "lib/__init__.py"], true]);
    let open = json!([[], ["app/__init__.py", "lib/__init__.py"], false]);
    let import = "from app.core import score\n";
    for (text, expected) in [
        (format!("def go():\n    {import}    return score\n"), &user),
        (format!("{import}TABLE = [score]\n"), &user),
        (format!("{import}__all__ = ['score']\n"), &passes_on),
        (
            format!("{import}def go(score):\n    return len(score, score=1)\n"),
            &passes_on,
        ),
        (
            format!("{import}def go(*score: str):\n    return score\n"),
            &passes_on,
        ),
        (
            format!("{import}def go(**score: str):\n    return score\n"),
            &passes_on,
        ),
        (format!("import os\n{import}print(os.score)\n"), &passes_on),
        (format!("{import}score = wrap(score)\n"), &open),
        (
            format!("from app import core\n{import}TABLE = [core.score]\n"),
            &open,
        ),
        (format!("{import}def broken(:\n    pass\n"), &open),
    ] {
        let snapshot = snapshot(&[("lib/__init__.py", &text)]);
        let code = read(&snapshot);
        let (attrs, mut limits) = users(snapshot, code, "app/core.py", "score");
        // The public variables of the file have a limit of their own.
        limits.retain(|limit| limit.starts_with("usingFiles for "));
        let found = ["userFiles", "reexportedIn", "usingFilesComplete"].map(|key| &attrs[key]);
        assert_eq!(json!(found), *expected, "{text}");
        let reason = if text.contains("broken(") {
            "the name in a file with a syntax error"
        } else {
            "the name beside its import"
        };
        let limit = format!(
            "usingFiles for score is a lower bound (0 counted); more places that may use app/core.py's definition: 1: lib/__init__.py ({reason})."
        );
        let expected = (expected == &open).then_some(limit);
        assert_eq!(limits, Vec::from_iter(expected), "{text}");
    }
}

#[test]
fn an_open_python_import_makes_the_count_a_lower_bound() {
    let guarded =
        "try:\n    from app.core import score\nexcept ImportError:\n    score = None\nscore(1)\n";
    for (text, place) in [
        (guarded, "open.py:2 (conditional import)"),
        (
            "from open import score\nscore(1)\n",
            "open.py:1 (unresolved import)",
        ),
        (
            "from app.core import *\nscore(1)\n",
            "open.py (the name beside its module)",
        ),
        (
            "import app.core as core\nprint(core.score)\n",
            "open.py (the name beside its module)",
        ),
        (
            "import importlib\nprint(importlib.import_module('app.core').score)\n",
            "open.py (the name beside a dynamic import)",
        ),
        (
            "def broken(:\n    pass\nprint(score)\n",
            "open.py (the name in a file with a syntax error)",
        ),
    ] {
        let snapshot = snapshot(&[
            ("main.py", "from app import score\nscore(1)\n"),
            ("open.py", text),
        ]);
        let code = read(&snapshot);
        let (attrs, limits) = users(snapshot, code, "app/core.py", "score");
        assert_eq!(
            (&attrs["userFiles"], &attrs["usingFilesComplete"]),
            (&json!(["main.py"]), &json!(false)),
            "{text}"
        );
        let expected = format!(
            "usingFiles for score is a lower bound (1 counted); more places that may use app/core.py's definition: 1: {place}."
        );
        assert_eq!(limits, [expected], "{text}");
    }
}

#[test]
fn an_open_import_of_another_name_of_the_definition_is_named_too() {
    let alias = ("names.py", "from app.core import score as go\n");
    let star = ("lib.py", "from names import *\n");
    let competing = (
        "lib.py",
        "from app.core import score as go\nfrom other import go\n",
    );
    let other = ("other.py", "def go():\n    pass\n");
    let chain = ("mid.py", "from lib import go as on\n");
    let imported = "from lib import go\ngo(1)\n";
    for (files, text, places) in [
        (vec![alias, star], imported, "1: open.py:1 (star import)"),
        (
            vec![competing, other],
            imported,
            "1: open.py:1 (ambiguous import)",
        ),
        (
            vec![alias, star, chain],
            "from mid import on\non(1)\n",
            "2: mid.py:1 (star import), open.py:1 (star import)",
        ),
        (
            vec![alias],
            "import names\nprint(names.go)\n",
            "1: open.py (the name beside its module)",
        ),
    ] {
        let snapshot = snapshot(&[&files[..], &[("open.py", text)]].concat());
        let code = read(&snapshot);
        let (attrs, mut limits) = users(snapshot, code, "app/core.py", "score");
        // The other file's `go` may be meant too.
        limits.retain(|limit| !limit.starts_with("usingFiles for go "));
        assert_eq!(attrs["usingFilesComplete"], json!(false), "{text}");
        let expected = format!(
            "usingFiles for score is a lower bound (1 counted); more places that may use app/core.py's definition: {places}."
        );
        assert_eq!(limits, [expected], "{text}");
    }
}

#[test]
fn python_counts_say_what_was_not_read() {
    let constant = snapshot(&[("sizes.py", "WIDTH = 3\n")]);
    let code = read(&constant);
    let (attrs, limits) = users(constant, code, "sizes.py", "WIDTH");
    assert_eq!(attrs, json!({"usingFilesComplete": false}));
    assert_eq!(
        limits,
        ["usingFiles is not counted for a Python module variable."]
    );

    let mut snapshot = snapshot(&[("main.py", "from app import score\n")]);
    let mut without_calls = read(&snapshot);
    without_calls.collected.remove("relation:calls");
    let (attrs, limits) = users(snapshot.clone(), without_calls, "app/core.py", "score");
    assert_eq!(attrs, json!({"usingFilesComplete": false}));
    assert_eq!(
        limits,
        ["Python imports or calls incomplete; usingFiles omitted."]
    );

    let entry = json!({"path": "app/big.py", "availability": "oversize"});
    snapshot
        .entries
        .push(serde_json::from_value(entry).expect("entry"));
    let code = read(&snapshot);
    let (attrs, limits) = users(snapshot, code, "app/core.py", "score");
    assert_eq!(
        (&attrs["usingFiles"], &attrs["usingFilesComplete"]),
        (&json!(1), &json!(false))
    );
    assert!(
        matches!(&limits[..], [only] if only.contains("not read: 1: app/big.py")),
        "{limits:?}"
    );
}
