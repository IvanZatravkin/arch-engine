//! The paths in what no macro reading turned into calls: which export a macro may use.

use tree_sitter::Node;

use super::super::syntax::{Src, children, is_comment};
use super::UnreadPath;

/// Every path below `tree` from byte `from` on. `definition`: `tree` is a `macro_rules!` body.
pub(super) fn paths_in(
    src: Src<'_>,
    tree: Node<'_>,
    from: usize,
    definition: bool,
) -> Vec<UnreadPath> {
    let (mut inside, mut blocks) = (Vec::new(), Vec::new());
    for around in std::iter::successors(tree.parent(), |node| node.parent()) {
        match (around.kind(), around.child_by_field_name("name")) {
            ("mod_item", Some(name)) => inside.push(src.text(name).to_string()),
            ("block", _) if inside.is_empty() => {
                let at = around.start_position();
                blocks.push(format!(":{}:{}", at.row, at.column));
            }
            _ => {}
        }
    }
    inside.reverse();
    blocks.reverse();
    let block = blocks.concat();
    let mut found = Vec::new();
    group(src, tree, &Path::at(tree), &mut found);
    // what belongs to a type (`Vec::<T>::new`, `u8::MAX`) is no export
    found.retain(|(at, path)| *at >= from && path.names.first().is_some_and(|head| head != ">"));
    let path = |(_, path): (usize, Path<'_>)| UnreadPath {
        segments: path.names,
        start: src.position(path.start),
        open: path.open,
        definition,
        inside: inside.clone(),
        block: block.clone(),
    };
    found.into_iter().map(path).collect()
}

/// A path as far as it is read.
#[derive(Clone)]
struct Path<'t> {
    names: Vec<String>,
    /// Its first name.
    start: Node<'t>,
    open: bool,
}

impl<'t> Path<'t> {
    fn at(start: Node<'t>) -> Self {
        Self {
            names: Vec::new(),
            start,
            open: false,
        }
    }
}

/// One bracket group, with the path in front of it: `a` for `a::{b, c}`. `*` after `::`, and what
/// a macro fills in or assembles there, stands for every name of the module: `a::self`. Each path
/// found comes with the place where it is complete.
fn group<'t>(src: Src<'_>, tree: Node<'t>, before: &Path<'t>, found: &mut Vec<(usize, Path<'t>)>) {
    let mut path = before.clone();
    let mut joined = true;
    for kid in children(tree).into_iter().filter(|kid| !is_comment(*kid)) {
        let text = src.text(kid);
        let text = if text == "$crate" { "crate" } else { text };
        let after = joined && !path.names.is_empty();
        if path.names.is_empty() {
            path = Path::at(kid);
        }
        joined = text == "::";
        if joined {
            if path.names.is_empty() {
                path.names.push("::".to_string());
            }
        } else if after && text.starts_with('{') {
            group(src, kid, &path, found);
            path.names.clear();
        } else if after && text.starts_with(['*', '$', '[']) {
            path.names.push("self".to_string());
            path.open |= !text.starts_with('*');
        } else {
            if !after {
                found.push((
                    kid.start_byte(),
                    std::mem::replace(&mut path, Path::at(kid)),
                ));
            }
            match kid.kind() {
                "identifier" | "crate" | "self" | "super" | "metavariable" if text != "Self" => {
                    path.names.push(text.to_string());
                }
                "token_tree" | "token_repetition" => group(src, kid, &Path::at(kid), found),
                "primitive_type" | "identifier" | ">" => path.names = vec![">".to_string()],
                "," => {
                    path = before.clone();
                    joined = true;
                }
                _ => {}
            }
        }
    }
    found.push((tree.end_byte(), path));
}
