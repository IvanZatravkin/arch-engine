//! Blocks, bindings, branches, loops and closures: where variables begin and end.

use tree_sitter::Node;

use super::super::super::syntax::{children, named_parts};
use super::super::body::Body;
use super::super::index::inner_scope;
use super::super::signatures::positional;
use super::super::std_methods;
use super::super::ty::{Ty, complete};
use super::{join, unit};

impl<'t> Body<'_, 't> {
    /// `expected` is what the place the closure is handed to says about its parameters.
    pub(in super::super) fn closure(&mut self, node: Node<'t>, expected: &[Ty]) -> Ty {
        let result = self.scoped(|body| {
            let mut parameters = Vec::new();
            let list = node.child_by_field_name("parameters");
            let slots = list.map(|list| positional(list, None)).unwrap_or_default();
            for (at, slot) in slots.into_iter().enumerate() {
                let given = expected.get(at).cloned().unwrap_or_default();
                let (pattern, written) = if slot.kind() == "parameter" {
                    (
                        slot.child_by_field_name("pattern"),
                        slot.child_by_field_name("type"),
                    )
                } else {
                    (Some(slot), None)
                };
                let ty = match written {
                    Some(written) => complete(&body.reader().ty(written), &given),
                    None => given,
                };
                if let Some(pattern) = pattern {
                    body.pattern(pattern, &ty);
                }
                parameters.push(ty);
            }
            let value = body.field_expr(node, "body");
            let value = node
                .child_by_field_name("return_type")
                .map_or(value, |written| body.reader().ty(written));
            (parameters, value)
        });
        let (parameters, mut value) = result;
        if children(node).iter().any(|child| child.kind() == "async") {
            value = Ty::Unknown;
        }
        Ty::Function(parameters, Box::new(value))
    }

    pub(super) fn block(&mut self, node: Node<'t>) -> Ty {
        let outer = self.place.scope.clone();
        self.place.scope = inner_scope(&outer, node);
        let value = self.scoped(|body| {
            let mut value = unit();
            for child in named_parts(node) {
                value = match child.kind() {
                    "label" | "attribute_item" | "inner_attribute_item" => continue,
                    "expression_statement" => {
                        let mut statement = Ty::Unknown;
                        for part in named_parts(child) {
                            statement = body.expr(part);
                        }
                        // not `()`: the block may end in `return x;` and have no value at all
                        if body.place.src.text(child).ends_with(';') {
                            Ty::Unknown
                        } else {
                            statement
                        }
                    }
                    "let_declaration" => {
                        body.expr(child);
                        Ty::Unknown
                    }
                    _ => body.expr(child),
                };
            }
            value
        });
        self.place.scope = outer;
        value
    }

    pub(super) fn declaration(&mut self, node: Node<'t>) -> Ty {
        let written = node
            .child_by_field_name("type")
            .map(|written| self.reader().ty(written));
        let value = match (node.child_by_field_name("value"), &written) {
            (Some(value), Some(Ty::Function(parameters, _)))
                if value.kind() == "closure_expression" =>
            {
                self.closure(value, parameters)
            }
            (Some(value), _) => self.expr(value),
            (None, _) => Ty::Unknown,
        };
        let ty = match written {
            Some(written) => complete(&written, &value),
            None => value,
        };
        // `let .. else` runs where the pattern's names do not exist yet
        if let Some(otherwise) = node.child_by_field_name("alternative") {
            self.expr(otherwise);
        }
        if let Some(pattern) = node.child_by_field_name("pattern") {
            self.pattern(pattern, &ty);
        }
        unit()
    }

    pub(super) fn constant(&mut self, node: Node<'t>) -> Ty {
        self.field_expr(node, "value");
        if let Some(name) = node.child_by_field_name("name") {
            let ty = node
                .child_by_field_name("type")
                .map_or(Ty::Unknown, |written| self.reader().ty(written));
            self.variables
                .push((self.place.src.text(name).to_string(), ty));
        }
        unit()
    }

    pub(super) fn branches(&mut self, node: Node<'t>) -> Ty {
        let then = self.scoped(|body| {
            body.field_expr(node, "condition");
            body.field_expr(node, "consequence")
        });
        match node.child_by_field_name("alternative") {
            Some(otherwise) => join(then, self.last_of(otherwise)),
            None => unit(),
        }
    }

    pub(super) fn matched(&mut self, node: Node<'t>) -> Ty {
        let value = self.field_expr(node, "value");
        let mut result = Ty::Unknown;
        let arms = node.child_by_field_name("body");
        for arm in arms.map(named_parts).unwrap_or_default() {
            if arm.kind() != "match_arm" {
                self.expr(arm);
                continue;
            }
            let ty = self.scoped(|body| {
                if let Some(guarded) = arm.child_by_field_name("pattern") {
                    // the first child is the pattern, which `_` makes an unnamed one
                    let condition = guarded.child_by_field_name("condition");
                    if let Some(pattern) = guarded.child(0) {
                        body.pattern(pattern, &value);
                    }
                    if let Some(condition) = condition {
                        body.expr(condition);
                    }
                }
                body.field_expr(arm, "value")
            });
            result = join(result, ty);
        }
        result
    }

    pub(super) fn for_each(&mut self, node: Node<'t>) -> Ty {
        let value = self.field_expr(node, "value");
        let item = std_methods::element(value.behind_pointers());
        self.scoped(|body| {
            if let Some(pattern) = node.child_by_field_name("pattern") {
                body.pattern(pattern, &item);
            }
            body.field_expr(node, "body");
        });
        unit()
    }
}
