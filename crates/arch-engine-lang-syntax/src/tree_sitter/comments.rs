//! Comments of a syntax tree as UTF-8 byte ranges of the text it was built from.

use tree_sitter::Node;

use super::node::preorder;

/// The tree counts bytes of UTF-16. Comments come in source order, so one pass over the text maps
/// them all. A carriage return before the line feed belongs to the line break, not to the comment.
pub(super) fn comment_ranges(root: Node<'_>, text: &str) -> Vec<(u32, u32)> {
    let mut units = Vec::new();
    preorder(root, |node| {
        if node.kind() == "comment" {
            units.push((node.start_byte() / 2, node.end_byte() / 2));
        }
        true
    });
    let mut chars = text.chars();
    let (mut seen, mut byte) = (0, 0);
    let mut byte_at = |unit: usize| {
        while seen < unit {
            let Some(ch) = chars.next() else { break };
            seen += ch.len_utf16();
            byte += ch.len_utf8();
        }
        byte
    };
    units
        .into_iter()
        .map(|(start, end)| {
            let (start, end) = (byte_at(start), byte_at(end));
            let length = text[start..end].trim_end_matches('\r').len();
            (start as u32, (start + length) as u32)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use arch_engine_engine::to_engine_snapshot;
    use arch_engine_types::Snapshot;
    use arch_engine_types::graph::Provider;
    use arch_engine_types::languages::TreeSitterLanguage;

    use crate::tree_sitter::TreeSitterProvider;

    #[test]
    fn python_comments_are_utf8_ranges_and_never_text_of_a_string() {
        let source = concat!(
            "# é 😀 first\r\n",
            "name = \"😀 # quoted\"  # after é\r\n",
            "def f():\r\n",
            "    \"\"\"# é in a docstring\r\n",
            "    # second line\r\n",
            "    \"\"\"\r\n",
            "    # 😀 last",
        );
        let snapshot = Snapshot {
            files: [
                ("a.py".into(), source.into()),
                ("none.py".into(), "x = '#'\n".into()),
                ("dist/b.py".into(), "# left out\n".into()),
            ]
            .into(),
            ..Snapshot::default()
        };
        let output = TreeSitterProvider::new(TreeSitterLanguage::Python)
            .collect(&to_engine_snapshot(&snapshot, &Default::default()))
            .unwrap();
        let texts: Vec<&str> = output.comments["a.py"]
            .iter()
            .map(|&(start, end)| &source[start as usize..end as usize])
            .collect();
        assert_eq!(texts, ["# é 😀 first", "# after é", "# 😀 last"]);
        assert!(output.comments["none.py"].is_empty());
        assert_eq!(output.comments.len(), 2);
    }
}
