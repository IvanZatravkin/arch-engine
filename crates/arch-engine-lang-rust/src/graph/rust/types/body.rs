//! One function body: variables in scope and the calls met on the way.

use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;

use tree_sitter::Node;

use super::super::architecture::{callee_name, expression_macro};
use super::super::syntax::{Src, named_children, named_parts};
use super::super::uses::Names;
use super::index::{Def, Index, Place, Space, inner_scope};
use super::proof;
use super::signatures::{Path, Reader, reader};
use super::ty::{FunctionId, Generics, Ty};
use super::{CallResolution, Open, Outcome, Source};

pub(super) struct Body<'i, 't> {
    pub index: &'i Index<'t>,
    pub names: &'i Names<'i>,
    pub place: Place<'t>,
    /// The captured file: macros are still macros here, and positions are taken from it.
    pub original: Src<'t>,
    /// Innermost last.
    pub variables: Vec<(String, Ty)>,
    pub generics: Generics,
    pub own: Option<Ty>,
    pub found: Vec<CallResolution>,
    /// Nodes of the walked tree that have their result.
    pub done: HashSet<usize>,
    /// Ends of the macro calls already recorded.
    pub macro_ends: HashSet<(u32, u32)>,
}

/// What is walked on its own: a function, or an initialiser outside every function.
#[derive(Clone, Copy)]
pub(super) enum Part {
    Function(FunctionId),
    /// Position in `Index::constants`.
    Constant(usize),
}

pub(super) fn walk<'i, 't>(
    index: &'i Index<'t>,
    names: &'i Names<'i>,
    sources: &BTreeMap<&str, Source<'t>>,
    part: Part,
) -> Vec<CallResolution> {
    let found = match part {
        Part::Function(id) => index.functions.get(id).map(|f| (&f.place, f.node)),
        Part::Constant(at) => index.constants.get(at).map(|c| (&c.place, c.node)),
    };
    let Some((place, node)) = found else {
        return Vec::new();
    };
    let source = sources.get(place.src.file);
    let mut body = Body {
        index,
        names,
        place: place.clone(),
        original: source.map_or(place.src, |source| source.src),
        variables: Vec::new(),
        generics: Generics::new(),
        own: None,
        found: Vec::new(),
        done: HashSet::new(),
        macro_ends: HashSet::new(),
    };
    // macros first: a rewritten one must not be recorded a second time as a call
    if let Some(root) = source.and_then(|source| {
        source
            .tree
            .root_node()
            .descendant_for_byte_range(node.start_byte(), node.end_byte())
    }) {
        body.macros(root);
    }
    match part {
        Part::Function(id) => body.function(id),
        Part::Constant(_) => {
            body.expr(node);
        }
    }
    body.missed(node);
    body.found
}

/// Every node of a part in source order, with its block chain. Items of their own, token trees
/// and attributes are left out.
fn each_node<'t>(root: Node<'t>, scope: &Arc<str>, mut visit: impl FnMut(Node<'t>, &Arc<str>)) {
    let mut open = vec![(root, scope.clone())];
    while let Some((node, outer)) = open.pop() {
        let own_item = matches!(
            node.kind(),
            "function_item" | "impl_item" | "trait_item" | "mod_item"
        );
        if (own_item && node.id() != root.id())
            || matches!(
                node.kind(),
                "token_tree" | "attribute_item" | "inner_attribute_item"
            )
        {
            continue;
        }
        let scope = if node.kind() == "block" {
            inner_scope(&outer, node)
        } else {
            outer
        };
        visit(node, &scope);
        for child in named_children(node).into_iter().rev() {
            open.push((child, scope.clone()));
        }
    }
}

impl<'t> Body<'_, 't> {
    fn function(&mut self, id: FunctionId) {
        let index = self.index;
        let Some(function) = index.functions.get(id) else {
            return;
        };
        let own = function.owner.map(|_| function.self_type.clone());
        let mut generics = Generics::new();
        if let Some(owner) = function.owner {
            let none = Generics::new();
            self.reader_with(&none, own.as_ref())
                .parameters(owner, &mut generics);
        }
        let outer = generics.clone();
        self.reader_with(&outer, own.as_ref())
            .parameters(function.node, &mut generics);
        self.generics = generics;
        self.own = own;
        if function.has_self() {
            self.variables
                .push(("self".to_string(), function.self_type.clone()));
        }
        let written = function
            .node
            .child_by_field_name("parameters")
            .map(named_parts)
            .unwrap_or_default()
            .into_iter()
            .filter(|parameter| parameter.kind() == "parameter")
            .filter_map(|parameter| parameter.child_by_field_name("pattern"))
            .filter(|pattern| pattern.kind() != "self");
        for (pattern, ty) in written.zip(&function.parameters) {
            self.pattern(pattern, ty);
        }
        if let Some(body) = function.node.child_by_field_name("body") {
            self.expr(body);
        }
    }

    fn reader_with<'s>(&'s self, generics: &'s Generics, own: Option<&'s Ty>) -> Reader<'s, 't> {
        reader(self.index, self.names, &self.place, generics, own)
    }

    /// The type reader at the current block.
    pub(super) fn reader(&self) -> Reader<'_, 't> {
        self.reader_with(&self.generics, self.own.as_ref())
    }

    pub(super) fn variable(&self, name: &str) -> Option<&Ty> {
        self.variables
            .iter()
            .rev()
            .find(|(known, _)| known == name)
            .map(|(_, ty)| ty)
    }

    /// Variables bound inside end with it.
    pub(super) fn scoped<R>(&mut self, walk: impl FnOnce(&mut Self) -> R) -> R {
        let outer = self.variables.len();
        let result = walk(self);
        self.variables.truncate(outer);
        result
    }

    pub(super) fn record(
        &mut self,
        node: Node<'_>,
        text: String,
        name: Option<String>,
        detail: Option<String>,
        outcome: Outcome,
    ) {
        let span = self.original.span(node);
        self.found.push(CallResolution {
            file: self.original.file.to_string(),
            start: (span.line, span.column),
            end: (span.end_line, span.end_column),
            text,
            name,
            detail,
            outcome,
        });
    }

    /// Calls the walk did not come to: in types, and in text that did not parse.
    fn missed(&mut self, root: Node<'t>) {
        self.variables.clear();
        let scope = self.place.scope.clone();
        let mut calls = Vec::new();
        each_node(root, &scope, |node, scope| {
            if node.kind() == "call_expression" {
                calls.push((node, scope.clone()));
            }
        });
        for (node, scope) in calls {
            if !self.done.contains(&node.id()) {
                self.place.scope = scope;
                self.call(node);
            }
        }
    }

    /// One result for every macro call that stands where an expression does.
    fn macros(&mut self, root: Node<'t>) {
        let scope = self.place.scope.clone();
        let mut invocations = Vec::new();
        each_node(root, &scope, |node, scope| {
            let parent = node.parent();
            if node.kind() == "macro_invocation"
                && expression_macro(node, parent, parent.and_then(|parent| parent.parent()))
            {
                invocations.push((node, scope.clone()));
            }
        });
        let readable = self.place.src;
        self.place.src = self.original;
        for (node, inner) in invocations {
            self.place.scope = inner;
            let path = node.child_by_field_name("macro");
            let written = path.map_or_else(
                || "<expr>".to_string(),
                |path| callee_name(self.original, path),
            );
            let outcome = path.map_or(
                Outcome::Open {
                    reason: Open::Unresolved,
                    candidates: Vec::new(),
                },
                |path| self.macro_outcome(self.reader().path(path, Space::Macro)),
            );
            let span = self.original.span(node);
            self.macro_ends.insert((span.end_line, span.end_column));
            let name = written.rsplit("::").next().map(str::to_string);
            self.record(node, format!("{written}!"), name, None, outcome);
        }
        self.place.src = readable;
        self.place.scope = scope;
    }

    fn macro_outcome(&self, path: Path) -> Outcome {
        let declared = |def: &Def| match def {
            Def::Macro(at) => self.index.macros.get(*at).cloned(),
            _ => None,
        };
        let unresolved = || Outcome::Open {
            reason: Open::Unresolved,
            candidates: Vec::new(),
        };
        match path {
            Path::Item(def) => declared(&def)
                .map_or_else(unresolved, |found| Outcome::Settled(proof::named(&found))),
            Path::Several(defs) => Outcome::Open {
                reason: Open::Ambiguous,
                candidates: defs.iter().filter_map(declared).collect(),
            },
            Path::Outside(_) => Outcome::External(proof::named_outside()),
            _ => unresolved(),
        }
    }
}
