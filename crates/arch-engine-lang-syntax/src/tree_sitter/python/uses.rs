//! Which of the names that a package's `__init__.py` imports it uses itself, besides passing them on.

use std::collections::HashSet;

use serde_json::json;
use tree_sitter::Node;

use super::super::node::{Source, preorder};
use super::Extracted;
use super::calls::{is_certain, lookup};
use super::extract_imports::site_key;
use super::extract_scopes::ScopeKind;
use super::imports::{Bound, Meaning};
use arch_engine_types::ts_types::EngineRelation;

/// A place that reads a name of the module, or may read it.
pub(super) struct Read {
    name: String,
    /// The `x` of `x.name` or `x.y.name`.
    object: Option<String>,
    certain: bool,
}

/// `scope_of` gives the index of the scope that a node is read in.
pub(super) fn reads(
    root: Node<'_>,
    source: &Source,
    facts: &Extracted,
    scope_of: impl Fn(Node<'_>) -> Option<usize>,
) -> Vec<Read> {
    let bindings = facts.scopes.values().flat_map(|scope| &scope.bindings);
    let written: HashSet<_> = bindings.map(|b| (b.line, b.column)).collect();
    let unfollowed = ["dotted_name", "list_splat_pattern", "keyword_pattern"];
    let mut found = Vec::new();
    preorder(root, |node| {
        if node.kind() != "identifier" {
            let declares = ["import", "import_from", "global", "nonlocal"];
            let statement = node.kind().strip_suffix("_statement");
            return !statement.is_some_and(|kind| declares.contains(&kind));
        }
        let (line, column, ..) = site_key(node);
        let (Some(parent), Some(scope)) = (node.parent(), scope_of(node)) else {
            return false;
        };
        let is_field = |field| parent.child_by_field_name(field) == Some(node);
        // The name of a definition or of an argument.
        if written.contains(&(line, column)) || is_field("name") {
            return false;
        }
        let name = source.text(node);
        let mut object = None;
        let certain = if is_field("attribute") {
            let mut value = parent;
            while let Some(inner) = value.child_by_field_name("object") {
                value = inner;
            }
            object = (value.kind() == "identifier").then(|| source.text(value));
            false
        } else {
            match lookup(&facts.scopes, &facts.scopes[scope].id, &name) {
                _ if unfollowed.contains(&parent.kind()) => false,
                Some((owner, bindings)) if owner.kind == ScopeKind::Module => {
                    is_certain(owner, &bindings)
                }
                Some((owner, _)) if owner.kind != ScopeKind::Class => return false,
                _ => false,
            }
        };
        found.push(Read {
            name,
            object,
            certain,
        });
        false
    });
    found
}

/// Names in `used` what the file itself uses of an import, and in `maybeUsed` what it may use.
/// An import inside a function or class passes nothing on.
pub(super) fn note(relation: &mut EngineRelation, facts: &Extracted, bound: &[Bound]) {
    let (Some(reads), Some(attrs)) = (&facts.reads, relation.attrs.as_mut()) else {
        return;
    };
    let at = (relation.location.line, relation.location.column);
    let is_outside = |object: &String| {
        let mut meanings = bound.iter().filter(|b| b.name == *object);
        meanings.all(|b| matches!(b.meaning, Meaning::External { .. }))
    };
    for entry in facts.imports.iter().filter(|e| (e.site.0, e.site.1) == at) {
        let name = entry.imported_name.as_deref().unwrap_or_default();
        if attrs["definitions"].get(name).is_none() {
            continue;
        }
        let mut uses = reads.iter().filter(|read| match &read.object {
            Some(object) => read.name == name && !is_outside(object),
            None => read.name == entry.bound_name,
        });
        let first = uses.next().map(|read| read.certain);
        let key = match first.map(|certain| certain || uses.any(|read| read.certain)) {
            _ if entry.scope_id != "module" => "used",
            Some(true) => "used",
            Some(false) => "maybeUsed",
            None => continue,
        };
        let mut names = attrs[key].as_array().cloned().unwrap_or_default();
        names.push(json!(name));
        attrs[key] = json!(names);
    }
}
