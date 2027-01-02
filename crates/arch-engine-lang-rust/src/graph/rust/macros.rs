//! Macros whose arguments are ordinary expressions, rewritten at equal length so that every
//! position stays true, and the names in all others.

mod names;
mod paths;

use std::collections::HashSet;
use std::ops::Range;

use tree_sitter::{Node, Parser, Tree};

use super::syntax::{Span, Src, children, named_children};

pub(super) use names::names_in;
use names::unread;

/// Macros of the standard library whose arguments are expressions, by last path segment.
pub(super) const READABLE: &[&str] = &[
    "assert",
    "assert_eq",
    "assert_ne",
    "debug_assert",
    "debug_assert_eq",
    "debug_assert_ne",
    "format",
    "print",
    "println",
    "eprint",
    "eprintln",
    "write",
    "writeln",
    "panic",
    "unreachable",
    "todo",
    "unimplemented",
    "format_args",
    "dbg",
    "matches",
    "vec",
];

/// The same of the package `anyhow`.
const READABLE_ANYHOW: &[&str] = &["bail", "anyhow", "ensure"];

/// A file with its readable macros written as calls. Text comes from the original file.
pub(super) struct Readable {
    pub text: String,
    pub tree: Tree,
    /// Byte ranges of the arguments that became readable, outermost first.
    pub arguments: Vec<Range<usize>>,
}

impl Readable {
    /// The node of the rewritten tree for the argument list at `range`, when that range is the
    /// argument list of a readable macro.
    pub(super) fn argument(&self, range: Range<usize>) -> Option<Node<'_>> {
        let at = self
            .arguments
            .binary_search_by_key(&range.start, |args| args.start)
            .ok()?;
        if self.arguments[at] != range {
            return None;
        }
        let node = self
            .tree
            .root_node()
            .descendant_for_byte_range(range.start, range.end)?;
        (node.start_byte() == range.start && node.end_byte() == range.end).then_some(node)
    }
}

/// An identifier in a macro call or a `macro_rules!` body that could not be read.
pub(super) struct UnreadName {
    pub name: String,
    pub span: Span,
}

/// A path of two names or more in such a macro, or one name that may be a module.
pub(super) struct UnreadPath {
    /// `self` last for every name there.
    pub segments: Vec<String>,
    /// Line and column of its first name.
    pub start: (u32, u32),
    /// The macro fills in a name after the first one.
    pub open: bool,
    /// In a `macro_rules!` body, which other files expand.
    pub definition: bool,
    /// The inline modules around the macro.
    pub inside: Vec<String>,
    /// The blocks around it in the innermost module, as they follow that module's scope.
    pub block: String,
}

pub(super) struct Unread {
    pub names: Vec<UnreadName>,
    pub paths: Vec<UnreadPath>,
}

/// The `macro_rules!` names one file defines. A repository macro is never readable.
pub(super) fn own_macros(src: Src<'_>, root: Node<'_>, names: &mut HashSet<String>) {
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        match node.kind() {
            "macro_definition" => {
                names.extend(
                    node.child_by_field_name("name")
                        .map(|name| src.text(name).to_string()),
                );
            }
            "token_tree" => {}
            _ => stack.extend(named_children(node)),
        }
    }
}

/// `None` for the tree when nothing in the file could be rewritten.
pub(super) fn read(
    src: Src<'_>,
    root: Node<'_>,
    own: &HashSet<String>,
) -> (Option<Readable>, Unread) {
    let (calls, bodies) = scan(src, root);
    let mut undone = vec![false; calls.len()];
    // One rewrite and parse, then one more for the calls whose arguments failed to parse.
    for attempt in 0..2 {
        let readable = readability(&calls, own, &undone);
        if !readable.contains(&true) {
            break;
        }
        let Some((text, tree)) =
            rewrite(src, &calls, &readable).and_then(|text| parse(&text).map(|tree| (text, tree)))
        else {
            break;
        };
        let broken = failing(&tree, &calls, &readable);
        if broken.is_empty() {
            let mut arguments: Vec<Range<usize>> = calls
                .iter()
                .zip(&readable)
                .filter(|(_, on)| **on)
                .map(|(call, _)| call.range.clone())
                .collect();
            arguments.sort_by_key(|range| range.start);
            let unread = unread(src, &calls, &readable, &bodies);
            return (
                Some(Readable {
                    text,
                    tree,
                    arguments,
                }),
                unread,
            );
        }
        if attempt == 1 {
            break;
        }
        for index in broken {
            undone[index] = true;
        }
    }
    // Nothing is rewritten: a tree for the rewritten text would be a third parse.
    let none = vec![false; calls.len()];
    (None, unread(src, &calls, &none, &bodies))
}

/// One macro call: in the syntax tree, or a `name!` pair inside another macro's token tree.
struct Call<'t> {
    name: String,
    /// Where the call starts: its macro path, or its name inside a token tree.
    start: usize,
    /// The `!`.
    bang: usize,
    /// The token tree, brackets included.
    range: Range<usize>,
    tree: Node<'t>,
    /// The name token of a call inside a token tree.
    name_token: Option<Node<'t>>,
    /// The macro whose token tree holds this call.
    parent: Option<usize>,
    /// The first comma of `matches!`: the pattern after it cannot be read.
    pattern: Option<usize>,
    /// The brackets at both ends of the token tree form a matching pair.
    sound: bool,
}

impl<'t> Call<'t> {
    fn new(
        src: Src<'_>,
        path: Node<'t>,
        bang: usize,
        tree: Node<'t>,
        parent: Option<usize>,
        name_token: Option<Node<'t>>,
    ) -> Self {
        let name = src
            .text(path)
            .rsplit("::")
            .next()
            .unwrap_or_default()
            .to_string();
        let range = tree.byte_range();
        let bytes = src.text.as_bytes();
        let close = range.end.saturating_sub(1);
        let sound = matches!(
            (bytes.get(range.start).copied(), bytes.get(close).copied()),
            (Some(b'('), Some(b')')) | (Some(b'['), Some(b']')) | (Some(b'{'), Some(b'}'))
        );
        let pattern = (name == "matches")
            .then(|| first_comma(src, tree))
            .flatten();
        Self {
            name,
            start: path.start_byte(),
            bang,
            range,
            tree,
            name_token,
            parent,
            pattern,
            sound,
        }
    }

    /// The position of the closing bracket.
    fn close(&self) -> usize {
        self.range.end.saturating_sub(1)
    }
}

fn first_comma(src: Src<'_>, tree: Node<'_>) -> Option<usize> {
    children(tree)
        .into_iter()
        .find(|kid| src.text(*kid) == ",")
        .map(|kid| kid.start_byte())
}

fn bang_between(src: Src<'_>, from: usize, to: usize) -> Option<usize> {
    let at = src
        .text
        .as_bytes()
        .get(from..to)?
        .iter()
        .position(|&byte| byte == b'!')?;
    Some(from + at)
}

/// Every macro call of the file, and the token trees of its `macro_rules!` bodies. A call's
/// parent comes before it in the list.
fn scan<'t>(src: Src<'_>, root: Node<'t>) -> (Vec<Call<'t>>, Vec<Node<'t>>) {
    let mut calls = Vec::new();
    let mut bodies = Vec::new();
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        match node.kind() {
            "attribute_item" | "inner_attribute_item" | "token_tree" => {}
            "macro_definition" => bodies.extend(
                named_children(node)
                    .into_iter()
                    .filter_map(|rule| rule.child_by_field_name("right")),
            ),
            "macro_invocation" => invocation(src, node, &mut calls),
            _ => stack.extend(named_children(node).into_iter().rev()),
        }
    }
    (calls, bodies)
}

fn invocation<'t>(src: Src<'_>, node: Node<'t>, calls: &mut Vec<Call<'t>>) {
    let Some(path) = node.child_by_field_name("macro") else {
        return;
    };
    let Some(tree) = named_children(node)
        .into_iter()
        .find(|kid| kid.kind() == "token_tree")
    else {
        return;
    };
    let Some(bang) = bang_between(src, path.end_byte(), tree.start_byte()) else {
        return;
    };
    let index = calls.len();
    calls.push(Call::new(src, path, bang, tree, None, None));
    token_calls(src, tree, index, calls);
}

/// The `name!` pairs inside a token tree, at any depth. Plain bracket groups pass their owner on.
fn token_calls<'t>(src: Src<'_>, tree: Node<'t>, owner: usize, calls: &mut Vec<Call<'t>>) {
    let mut stack = vec![(tree, owner)];
    while let Some((tree, owner)) = stack.pop() {
        let kids = children(tree);
        for (at, &kid) in kids.iter().enumerate() {
            if kid.kind() != "token_tree" {
                continue;
            }
            let named =
                at >= 2 && src.text(kids[at - 1]) == "!" && kids[at - 2].kind() == "identifier";
            if named {
                let index = calls.len();
                let name = kids[at - 2];
                let bang = kids[at - 1].start_byte();
                calls.push(Call::new(src, name, bang, kid, Some(owner), Some(name)));
                stack.push((kid, index));
            } else {
                stack.push((kid, owner));
            }
        }
    }
}

/// Which calls are read: a readable name that no repository macro claims, inside a readable
/// macro and outside its pattern.
fn readability(calls: &[Call<'_>], own: &HashSet<String>, undone: &[bool]) -> Vec<bool> {
    let mut readable: Vec<bool> = Vec::with_capacity(calls.len());
    for (index, call) in calls.iter().enumerate() {
        let inside = match call.parent {
            None => true,
            Some(parent) => {
                readable[parent]
                    && !calls[parent]
                        .pattern
                        .is_some_and(|comma| call.start > comma)
            }
        };
        let name = call.name.as_str();
        let listed =
            (READABLE.contains(&name) || READABLE_ANYHOW.contains(&name)) && !own.contains(name);
        readable.push(inside && listed && call.sound && !undone[index]);
    }
    readable
}

/// The text with every readable call written as a call, at the same byte length.
fn rewrite(src: Src<'_>, calls: &[Call<'_>], readable: &[bool]) -> Option<String> {
    let mut bytes = src.text.as_bytes().to_vec();
    for (call, _) in calls.iter().zip(readable).filter(|(_, on)| **on) {
        let (open, close) = (call.range.start, call.close());
        if call.name == "vec" {
            blank(&mut bytes, call.start..call.bang + 1);
            put(&mut bytes, open, b'[');
            put(&mut bytes, close, b']');
        } else {
            put(&mut bytes, call.bang, b'_');
            put(&mut bytes, open, b'(');
            put(&mut bytes, close, b')');
        }
        if let Some(comma) = call.pattern {
            blank(&mut bytes, comma..close);
        }
    }
    String::from_utf8(bytes).ok()
}

fn put(bytes: &mut [u8], at: usize, byte: u8) {
    if let Some(slot) = bytes.get_mut(at) {
        *slot = byte;
    }
}

/// Spaces for a range, line breaks kept so that every row stays where it was.
fn blank(bytes: &mut [u8], range: Range<usize>) {
    if let Some(span) = bytes.get_mut(range) {
        for byte in span.iter_mut() {
            if !matches!(*byte, b'\n' | b'\r') {
                *byte = b' ';
            }
        }
    }
}

fn parse(text: &str) -> Option<Tree> {
    let mut parser = Parser::new();
    parser
        .set_language(&tree_sitter_rust::LANGUAGE.into())
        .ok()?;
    parser.parse(text, None)
}

/// The readable calls whose argument list did not parse as written.
fn failing(tree: &Tree, calls: &[Call<'_>], readable: &[bool]) -> Vec<usize> {
    let root = tree.root_node();
    (0..calls.len())
        .filter(|&index| readable[index])
        .filter(|&index| !whole(root, calls[index].range.clone()))
        .collect()
}

/// Whether the node that covers `range` is exactly that range and free of errors.
fn whole(root: Node<'_>, range: Range<usize>) -> bool {
    root.descendant_for_byte_range(range.start, range.end)
        .is_some_and(|node| {
            node.start_byte() == range.start
                && node.end_byte() == range.end
                && !node.has_error()
                && !node.is_missing()
        })
}
