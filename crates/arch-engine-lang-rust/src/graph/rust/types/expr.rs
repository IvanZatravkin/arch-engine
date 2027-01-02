//! Expressions: their type, and every call inside them.

mod flow;
mod values;

use tree_sitter::Node;

use super::super::syntax::named_parts;
use super::body::Body;
use super::lookup::type_generics;
use super::proof::NUMBER;
use super::std_names::{self, ITERATOR};
use super::ty::{Ty, complete, outside, substitute};

fn unit() -> Ty {
    Ty::Tuple(Vec::new())
}

/// The type of two branches that must agree; one that diverges or says less gives way.
fn join(first: Ty, second: Ty) -> Ty {
    if first == Ty::Unknown || (first == unit() && second != Ty::Unknown) {
        second
    } else {
        complete(&first, &second)
    }
}

impl<'t> Body<'_, 't> {
    /// The type of `node`. A kind that is not known is walked into all the same.
    pub(super) fn expr(&mut self, node: Node<'t>) -> Ty {
        match node.kind() {
            "self" => self.variable("self").cloned().unwrap_or_default(),
            "identifier" | "scoped_identifier" => self.name(node),
            "generic_function" => match node.child_by_field_name("function") {
                Some(function) => self.expr(function),
                None => Ty::Unknown,
            },
            "call_expression" => self.call(node),
            "field_expression" => self.field(node),
            "integer_literal" | "float_literal" => outside(NUMBER, Vec::new()),
            "string_literal" if !self.place.src.text(node).starts_with('b') => {
                outside("str", Vec::new())
            }
            "raw_string_literal" if self.place.src.text(node).starts_with('r') => {
                outside("str", Vec::new())
            }
            "boolean_literal" => outside("bool", Vec::new()),
            "char_literal" if !self.place.src.text(node).starts_with('b') => {
                outside("char", Vec::new())
            }
            "unit_expression" => unit(),
            "parenthesized_expression" | "reference_expression" | "unsafe_block" => {
                self.last_of(node)
            }
            "unary_expression" => self.unary(node),
            "try_expression" => self.question(node),
            "range_expression" => {
                let mut item = Ty::Unknown;
                for child in named_parts(node) {
                    item = join(item, self.expr(child));
                }
                outside(ITERATOR, vec![item])
            }
            "index_expression" => self.indexed(node),
            "array_expression" => self.array(node),
            "tuple_expression" => Ty::Tuple(
                named_parts(node)
                    .into_iter()
                    .filter(|child| child.kind() != "attribute_item")
                    .map(|child| self.expr(child))
                    .collect(),
            ),
            "struct_expression" => self.structure(node),
            "closure_expression" => self.closure(node, &[]),
            "block" => self.block(node),
            "let_declaration" => self.declaration(node),
            "let_condition" => {
                let value = self.field_expr(node, "value");
                if let Some(pattern) = node.child_by_field_name("pattern") {
                    self.pattern(pattern, &value);
                }
                outside("bool", Vec::new())
            }
            "if_expression" => self.branches(node),
            "match_expression" => self.matched(node),
            "while_expression" => {
                self.scoped(|body| body.each_child(node));
                unit()
            }
            "for_expression" => self.for_each(node),
            "const_item" | "static_item" => self.constant(node),
            "enum_variant" => {
                self.field_expr(node, "value");
                Ty::Unknown
            }
            "macro_invocation"
            | "macro_definition"
            | "token_tree"
            | "function_item"
            | "impl_item"
            | "trait_item"
            | "mod_item"
            | "foreign_mod_item"
            | "use_declaration"
            | "attribute_item"
            | "inner_attribute_item"
            | "line_comment"
            | "block_comment"
            | "label" => Ty::Unknown,
            "type_cast_expression" => {
                self.each_child(node);
                Ty::Unknown
            }
            // calls inside a type are picked up after the walk
            kind if kind.ends_with("_type") || kind.contains("type_") => Ty::Unknown,
            _ => {
                self.each_child(node);
                Ty::Unknown
            }
        }
    }

    fn each_child(&mut self, node: Node<'t>) {
        for child in named_parts(node) {
            self.expr(child);
        }
    }

    /// Walks every child; the value is that of the last one that is code.
    fn last_of(&mut self, node: Node<'t>) -> Ty {
        let mut value = Ty::Unknown;
        for child in named_parts(node) {
            if !matches!(
                child.kind(),
                "mutable_specifier" | "label" | "attribute_item"
            ) {
                value = self.expr(child);
            }
        }
        value
    }

    fn field_expr(&mut self, node: Node<'t>, field: &str) -> Ty {
        node.child_by_field_name(field)
            .map_or(Ty::Unknown, |child| self.expr(child))
    }

    fn unary(&mut self, node: Node<'t>) -> Ty {
        let value = self.last_of(node);
        if node.child(0).is_none_or(|operator| operator.kind() != "*") {
            // an operator of a repository type may return anything
            return match value {
                Ty::Outside(..) => value,
                _ => Ty::Unknown,
            };
        }
        match &value {
            Ty::Raw(target) => (**target).clone(),
            Ty::Outside(name, arguments) if std_names::is_pointer(name) => {
                arguments.first().cloned().unwrap_or_default()
            }
            Ty::Own(id, arguments) => {
                let target = self
                    .index
                    .types
                    .get(*id)
                    .and_then(|def| def.target.as_ref());
                match target {
                    Some(target) => substitute(target, &type_generics(self.index, *id, arguments)),
                    // references are dropped, so `*` on one changes nothing
                    None => value.clone(),
                }
            }
            _ => value,
        }
    }

    fn question(&mut self, node: Node<'t>) -> Ty {
        let value = self.last_of(node);
        match value.behind_pointers() {
            Ty::Outside(name, arguments) if matches!(&**name, "Option" | "Result") => {
                arguments.first().cloned().unwrap_or_default()
            }
            _ => Ty::Unknown,
        }
    }
}
