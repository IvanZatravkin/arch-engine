//! The text by which a row is ranked: its source, or what it says about itself.

use arch_engine_types::EngineEntity;
use arch_engine_types::graph::rank::{Passages, Ranker};

use super::{rust_names::attr, store::Store};

pub(super) fn passages<'r>(
    store: &'r Store<'_>,
    ranker: &'r dyn Ranker,
    row: &'r EngineEntity,
) -> Passages<'r> {
    // A row about a declaration or a member is compared by the source of that.
    let subject = attr(&row.attrs, "joinKey")
        .and_then(|id| store.get(id))
        .filter(|joined| matches!(joined.kind.as_str(), "declaration" | "member"))
        .unwrap_or(row);
    let file = &subject.location.file;
    let heading = match subject.qualified_name.as_ref().or(subject.name.as_ref()) {
        Some(name) if !name.is_empty() => format!("{file}\n{name}"),
        _ => file.clone(),
    };
    let source = ranker.source(file).and_then(|text| code_of(subject, text));
    let (text, first_line) = match source {
        Some((text, line)) => (Some(text), line),
        None => (own_words(row), row.location.line.max(1)),
    };
    Passages {
        heading,
        text,
        first_line,
    }
}

/// What a module holds, or a declaration with the comment above it, and the first line of that.
fn code_of<'r>(entity: &EngineEntity, source: &'r str) -> Option<(&'r str, u32)> {
    match entity.kind.as_str() {
        "module" | "file" => return (!source.is_empty()).then_some((source, 1)),
        "declaration" | "member" => {}
        _ => return None,
    }
    let at = &entity.location;
    let lines: Vec<&str> = source.split_inclusive('\n').collect();
    let declared = (at.line as usize).checked_sub(1)?;
    // A span that ends in column 1 ends with the line before.
    let end = at.end_line.map_or(at.line, |end| {
        end.saturating_sub(u32::from(at.end_column == Some(1)))
    });
    let end = (end.max(at.line) as usize).min(lines.len());
    if declared >= end {
        return None;
    }
    let first = comment_start(&lines, declared);
    let byte = |line: usize| lines[..line].iter().map(|text| text.len()).sum::<usize>();
    let text = source[byte(first)..byte(end)].trim_end();
    Some((text, first as u32 + 1))
}

fn comment_start(lines: &[&str], declared: usize) -> usize {
    let mut first = declared;
    while let Some(previous) = first.checked_sub(1) {
        let line = lines[previous].trim();
        if line.starts_with("//") || line.starts_with('#') {
            first = previous;
        } else if line.ends_with("*/")
            && let Some(open) = lines[..first]
                .iter()
                .rposition(|line| line.contains("/*"))
                .filter(|&open| lines[open].trim_start().starts_with("/*"))
        {
            first = open;
        } else {
            break;
        }
    }
    first
}

fn own_words(row: &EngineEntity) -> Option<&str> {
    ["title", "doc", "signature"]
        .iter()
        .find_map(|key| attr(&row.attrs, key))
        .or(row.name.as_deref())
}

#[cfg(test)]
mod tests {
    use arch_engine_engine::graph::Engine;
    use arch_engine_types::graph::rank::{Ask, Ranking};
    use arch_engine_types::graph::{ProviderOutput, SnapshotFacts};
    use serde_json::{Value, json};

    use super::*;

    const SOURCE: &str = "mod demo;\nlet x = 1; /* not above */\n/* Runs\n   it. */\n#[inline]\npub fn run() {\n}\n\nfn next() {}\n";

    struct Sources;

    impl Ranker for Sources {
        fn source(&self, file: &str) -> Option<&str> {
            (file == "src/lib.rs").then_some(SOURCE)
        }

        fn rank(&self, _: &Ask<'_>, _: &[Passages<'_>]) -> Ranking {
            unreachable!("only the texts are asked for")
        }
    }

    fn row(kind: &str, file: &str, end: (u32, u32), name: Value, attrs: Value) -> EngineEntity {
        serde_json::from_value(json!({
            "id": name, "kind": kind, "provider": "fixture", "name": name, "certainty": "syntax",
            "location": {"file": file, "line": end.0.min(6), "column": 1, "endLine": end.0, "endColumn": end.1},
            "attrs": attrs,
        }))
        .expect("entity")
    }

    #[test]
    fn a_row_is_compared_by_its_code_or_else_by_its_own_words() {
        let mut function = row("declaration", "src/lib.rs", (8, 1), json!("run"), json!({}));
        function.qualified_name = Some("demo::run".into());
        let mut method = row("member", "src/lib.rs", (8, 1), json!("crop"), json!({}));
        method.qualified_name = Some("Box.crop".into());
        let output = ProviderOutput {
            provider: "fixture".into(),
            entities: vec![function.clone(), method],
            ..ProviderOutput::default()
        };
        let engine = Engine::new(vec![output], SnapshotFacts::default());
        let store = Store::new(&engine);
        let at = |line| (line, 2);
        let joined = |id| json!({"joinKey": id, "title": "unused"});
        let code = "/* Runs\n   it. */\n#[inline]\npub fn run() {\n}";
        for (row, heading, text, line) in [
            (
                row("module", "src/lib.rs", at(1), json!("lib.rs"), json!({})),
                "src/lib.rs\nlib.rs",
                SOURCE,
                1,
            ),
            (function, "src/lib.rs\ndemo::run", code, 3),
            (
                row("extension", "rows", at(1), json!("row"), joined("run")),
                "src/lib.rs\ndemo::run",
                code,
                3,
            ),
            (
                row("extension", "rows", at(1), json!("row"), joined("crop")),
                "src/lib.rs\nBox.crop",
                code,
                3,
            ),
            (
                row(
                    "extension",
                    "",
                    at(1),
                    json!("4f1c"),
                    json!({"title": "Crop a box"}),
                ),
                "\n4f1c",
                "Crop a box",
                1,
            ),
            (
                row("member", "src/unread.rs", at(4), json!("size"), json!({})),
                "src/unread.rs\nsize",
                "size",
                4,
            ),
        ] {
            let found = passages(&store, &Sources, &row);
            assert_eq!(
                (found.heading.as_str(), found.text, found.first_line),
                (heading, Some(text), line)
            );
        }
    }
}
