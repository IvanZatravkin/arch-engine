//! Tags in Python files, read with the real Python reader.

use arch_engine_engine::to_engine_snapshot;
use arch_engine_lang_syntax::tree_sitter::TreeSitterProvider;
use arch_engine_query::EngineQuery;
use arch_engine_types::graph::{Provider, ProviderOutput};
use arch_engine_types::languages::TreeSitterLanguage;
use arch_engine_types::{EngineSnapshot, Snapshot};
use serde_json::{Value, json};

use super::tests::{has, provider, run_head, tags_of};

fn captured(files: &[(&str, &str)]) -> (EngineSnapshot, ProviderOutput) {
    let snapshot = Snapshot {
        files: files
            .iter()
            .map(|&(path, text)| (path.into(), text.into()))
            .collect(),
        ..Snapshot::default()
    };
    let head = to_engine_snapshot(&snapshot, &Default::default());
    let code = TreeSitterProvider::new(TreeSitterLanguage::Python)
        .collect(&head)
        .unwrap();
    (head, code)
}

fn details(output: &ProviderOutput) -> Vec<&str> {
    output.limits.iter().map(|l| l.detail.as_str()).collect()
}

#[test]
fn python_tags_name_the_definition_below_and_ignore_strings_and_trailing_comments() {
    let source = r##""""Points of a game.

# @topic in-docstring
"""
import os

mark = "é😀 # @topic quoted"  # @topic trailing
# @topic [points, rank]
# Counts only finished rounds.
@cached(size=4)
def score(value):
    """Adds up.

    # @topic in-function-docstring
    """
    return f"""
# @topic in-string
{value}"""


# @topic board
class Board:
    # @topic shown
    @property
    def name(self):
        return "b"

    # @topic saved
    async def save(self):
        pass

# @topic loose

LIMIT = 1
"##;
    let (head, code) = captured(&[("game.py", source)]);
    let (engine, output) = run_head(head, vec![code], None);
    let found = engine
        .query_all(&json!([["extensions", {"kind": "code-tag"}]]))
        .unwrap();
    let mut rows: Vec<_> = found
        .items
        .iter()
        .map(|item| {
            let attrs = item.attrs.as_ref().unwrap();
            let text = |key: &str| attrs.get(key).and_then(Value::as_str).unwrap_or("-");
            (
                attrs["tagLine"].as_u64().unwrap(),
                text("value"),
                text("targetKind"),
                text("symbol"),
                item.location.line,
            )
        })
        .collect();
    rows.sort_unstable();
    assert_eq!(
        rows,
        [
            (8, "points", "declaration", "score", 10),
            (8, "rank", "declaration", "score", 10),
            (21, "board", "declaration", "Board", 22),
            (23, "shown", "member", "name", 24),
            (28, "saved", "member", "save", 29),
            (32, "loose", "unattached", "-", 32),
        ]
    );
    assert_eq!(
        details(&output),
        ["Unattached @topic tag at game.py:32 has no matching declaration below."]
    );
}

#[test]
fn python_tags_at_the_top_describe_the_file() {
    let files = [
        (
            "script.py",
            "#!/usr/bin/env python3\n# @feature demo\nimport os\n",
        ),
        (
            "bom.py",
            "\u{FEFF}# @feature demo\r\n\"\"\"Text.\"\"\"\r\nx = 1\r\n",
        ),
        (
            "after.py",
            "# Licence\nr'''Text \\''' goes\non.'''  # note\n\n# @feature demo\nfrom os import path\n",
        ),
        ("only.py", "\"\"\"Text.\"\"\"\n# @feature demo\n"),
    ];
    let (head, code) = captured(&files);
    let (_, output) = run_head(head, vec![code], None);
    for (file, _) in files {
        let rows = tags_of(&output, file);
        assert!(has(&rows, "feature", "demo", "file"), "{file}: {rows:?}");
    }

    let (head, code) = captured(&[
        (
            "direct.py",
            "\"\"\"Text.\"\"\"\n# @feature demo\ndef f(): pass\n",
        ),
        ("late.py", "'Text.'\nx = 1\n# @feature demo\n\nimport os\n"),
    ]);
    let (_, output) = run_head(head, vec![code], None);
    let direct = tags_of(&output, "direct.py");
    assert!(has(&direct, "feature", "demo", "declaration"), "{direct:?}");
    let late = tags_of(&output, "late.py");
    assert!(has(&late, "feature", "demo", "unattached"), "{late:?}");
}

#[test]
fn python_files_that_were_not_read_are_named() {
    let tagged = "# @topic demo\ndef f(): pass\n";
    let (head, mut code) = captured(&[
        ("dist/built.py", tagged),
        ("lost.py", tagged),
        ("old.py", "# @topic demo\rdef f(): pass\r"),
        ("read.py", tagged),
    ]);
    code.comments.remove("lost.py");
    let (_, output) = run_head(head.clone(), vec![code], None);
    assert_eq!(
        details(&output),
        [
            "python provider not-collected for lost.py: its comments are missing, so its code tags were not read.",
            "python provider not-collected for old.py: a line ends with a single carriage return, so its code tags were not read.",
        ]
    );
    let rows = tags_of(&output, "read.py");
    assert!(has(&rows, "topic", "demo", "declaration"));

    let go = provider("go", "m.go", &[("go:d:f", "declaration", 1, "f")]);
    let (_, output) = run_head(head, vec![go], None);
    assert_eq!(
        details(&output),
        [
            "Uncaptured source file dist/built.py (not-selected); code tags were not read.",
            "python declarations were not collected; code tags in python files could not attach.",
        ]
    );
}
