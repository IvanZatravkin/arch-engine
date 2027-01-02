//! The names in what no macro reading turned into calls.

use std::collections::HashSet;

use tree_sitter::Node;

use super::super::syntax::{Src, children};
use super::paths::paths_in;
use super::{Call, Unread, UnreadName};

/// Reserved words. Tree-sitter may still give one of them as an identifier inside a token tree.
const KEYWORDS: &[&str] = &[
    "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum", "extern",
    "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move", "mut", "pub",
    "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true", "type",
    "unsafe", "use", "where", "while",
];

/// Whether a call sits inside a macro read as a whole, or inside a readable macro's pattern.
fn covered(calls: &[Call<'_>], readable: &[bool], index: usize) -> bool {
    let mut at = index;
    while let Some(parent) = calls[at].parent {
        if !readable[parent]
            || calls[parent]
                .pattern
                .is_some_and(|comma| calls[at].start > comma)
        {
            return true;
        }
        at = parent;
    }
    false
}

/// Every identifier and path of a `macro_rules!` body, of an unreadable macro call and of a
/// readable macro's pattern. Each name is reported once per macro, at its first place.
pub(super) fn unread(
    src: Src<'_>,
    calls: &[Call<'_>],
    readable: &[bool],
    bodies: &[Node<'_>],
) -> Unread {
    let mut found: Vec<(usize, UnreadName)> = Vec::new();
    let mut paths = Vec::new();
    for &body in bodies {
        found.extend(named_once(src, identifiers(src, body)));
        paths.extend(paths_in(src, body, 0, true));
    }
    for (index, call) in calls.iter().enumerate() {
        // a readable macro is read up to its pattern, and all of it when it has none
        let from = if readable[index] {
            call.pattern
        } else {
            Some(0)
        };
        let Some(from) = from.filter(|_| !covered(calls, readable, index)) else {
            continue;
        };
        let nodes = call
            .name_token
            .into_iter()
            .chain(identifiers(src, call.tree))
            .filter(|node| node.start_byte() >= from)
            .collect();
        found.extend(named_once(src, nodes));
        paths.extend(paths_in(src, call.tree, from, false));
    }
    found.sort_by_key(|(at, _)| *at);
    let names = found.into_iter().map(|(_, name)| name).collect();
    Unread { names, paths }
}

/// Every name in a file that no crate reaches, except where an item declares it.
pub(in super::super) fn names_in(src: Src<'_>, root: Node<'_>) -> Vec<UnreadName> {
    let declares = |node: &Node<'_>| {
        node.parent().is_some_and(|item| {
            item.kind().ends_with("_item") && item.child_by_field_name("name") == Some(*node)
        })
    };
    let mut names = identifiers(src, root);
    names.retain(|node| !declares(node));
    let found = named_once(src, names);
    found.into_iter().map(|(_, name)| name).collect()
}

fn named_once(src: Src<'_>, nodes: Vec<Node<'_>>) -> Vec<(usize, UnreadName)> {
    let mut seen = HashSet::new();
    nodes
        .into_iter()
        .filter(|node| seen.insert(src.text(*node)))
        .map(|node| {
            let name = UnreadName {
                name: src.text(node).to_string(),
                span: src.span(node),
            };
            (node.start_byte(), name)
        })
        .collect()
}

/// Identifiers below `root` in document order, without reserved words.
fn identifiers<'t>(src: Src<'_>, root: Node<'t>) -> Vec<Node<'t>> {
    let mut found = Vec::new();
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        if !matches!(node.kind(), "identifier" | "field_identifier") {
            stack.extend(children(node));
        } else if !KEYWORDS.contains(&src.text(node)) {
            found.push(node);
        }
    }
    found.sort_by_key(|node| node.start_byte());
    found
}
