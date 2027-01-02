//! Patterns: the variables they bind.

use std::collections::HashMap;

use tree_sitter::Node;

use super::super::syntax::named_parts;
use super::body::Body;
use super::index::{Def, Space};
use super::lookup::type_generics;
use super::signatures::{Path, positional};
use super::std_methods;
use super::ty::{Generics, Ty, TypeId, substitute};

/// The position of slot `at` among `total` values: `..` skips to the end.
fn position(slots: &[Node<'_>], at: usize, total: usize) -> usize {
    let rest = slots
        .iter()
        .position(|slot| slot.kind() == "remaining_field_pattern");
    match rest {
        Some(rest) if at > rest => (total + at).saturating_sub(slots.len()),
        _ => at,
    }
}

impl<'i, 't> Body<'i, 't> {
    /// Binds the variables of `pattern` to the parts of `ty`, and walks the code in it.
    pub(super) fn pattern(&mut self, pattern: Node<'t>, ty: &Ty) {
        // `const { .. }` may stand in a pattern; it sees no variable of this one
        let mut open = vec![pattern];
        while let Some(node) = open.pop() {
            if node.kind() == "const_block" {
                self.expr(node);
            } else {
                open.extend(named_parts(node));
            }
        }
        self.bind(pattern, ty);
    }

    fn bind(&mut self, pattern: Node<'t>, ty: &Ty) {
        match pattern.kind() {
            "identifier" | "shorthand_field_identifier" => {
                let name = self.place.src.text(pattern);
                // a capitalised name is a constant or a unit variant
                if !name.starts_with(char::is_uppercase) {
                    self.variables.push((name.to_string(), ty.clone()));
                }
            }
            "tuple_pattern" => self.bind_tuple(pattern, ty),
            "slice_pattern" => self.bind_slice(pattern, ty),
            "tuple_struct_pattern" => self.bind_tuple_struct(pattern, ty),
            "struct_pattern" => self.bind_struct(pattern, ty),
            // every alternative binds the same names
            "or_pattern" => {
                if let Some(&first) = named_parts(pattern).first() {
                    self.bind(first, ty);
                }
            }
            "mut_pattern" | "ref_pattern" | "reference_pattern" | "captured_pattern" => {
                for child in named_parts(pattern) {
                    if child.kind() != "mutable_specifier" {
                        self.bind(child, ty);
                    }
                }
            }
            _ => {}
        }
    }

    fn bind_tuple(&mut self, pattern: Node<'t>, ty: &Ty) {
        let whole = ty.behind_pointers();
        let slots = positional(pattern, None);
        let total = match whole {
            Ty::Tuple(items) => items.len(),
            _ => slots.len(),
        };
        for (at, &slot) in slots.iter().enumerate() {
            let part = match whole {
                Ty::Tuple(_) => whole.argument(position(&slots, at, total)),
                _ => Ty::Unknown,
            };
            self.bind(slot, &part);
        }
    }

    fn bind_slice(&mut self, pattern: Node<'t>, ty: &Ty) {
        let element = std_methods::element(ty.behind_pointers());
        for slot in positional(pattern, None) {
            let rest = slot.kind() == "captured_pattern"
                && self.place.src.text(slot).trim_end().ends_with("..");
            self.bind(slot, if rest { ty } else { &element });
        }
    }

    fn bind_tuple_struct(&mut self, pattern: Node<'t>, ty: &Ty) {
        let head = pattern.child_by_field_name("type");
        let slots = positional(pattern, head);
        let name = head.map_or("", |head| self.place.src.text(head));
        let of_std = match (name, ty.behind_pointers()) {
            ("Some", Ty::Outside(outer, all)) if &**outer == "Option" => all.first(),
            ("Ok", Ty::Outside(outer, all)) if &**outer == "Result" => all.first(),
            ("Err", Ty::Outside(outer, all)) if &**outer == "Result" => all.get(1),
            _ => None,
        }
        .cloned();
        if matches!(name, "Some" | "Ok" | "Err") {
            let part = of_std.unwrap_or_default();
            for slot in slots {
                self.bind(slot, &part);
            }
            return;
        }
        let (fields, generics) = self.pattern_fields(head, ty);
        let total = fields.as_ref().map_or(slots.len(), |fields| fields.len());
        for (at, &slot) in slots.iter().enumerate() {
            let key = position(&slots, at, total).to_string();
            let part = fields
                .and_then(|fields| fields.get(&key))
                .map_or(Ty::Unknown, |written| substitute(written, &generics));
            self.bind(slot, &part);
        }
    }

    fn bind_struct(&mut self, pattern: Node<'t>, ty: &Ty) {
        let head = pattern.child_by_field_name("type");
        let (fields, generics) = self.pattern_fields(head, ty);
        for child in named_parts(pattern) {
            if child.kind() != "field_pattern" {
                continue;
            }
            let Some(name) = child.child_by_field_name("name") else {
                continue;
            };
            let part = fields
                .and_then(|fields| fields.get(self.place.src.text(name)))
                .map_or(Ty::Unknown, |written| substitute(written, &generics));
            self.bind(child.child_by_field_name("pattern").unwrap_or(name), &part);
        }
    }

    /// The fields a pattern's head names, and what the type parameters are in the matched value.
    fn pattern_fields(
        &self,
        head: Option<Node<'t>>,
        ty: &Ty,
    ) -> (Option<&'i HashMap<String, Ty>>, Generics) {
        let Some((id, variant)) = head.and_then(|head| self.constructed(head)) else {
            return (None, Generics::new());
        };
        let generics = match ty.behind_pointers() {
            Ty::Own(matched, arguments) if *matched == id => {
                type_generics(self.index, id, arguments)
            }
            _ => Generics::new(),
        };
        (self.fields(id, variant.as_deref()), generics)
    }

    pub(super) fn fields(
        &self,
        id: TypeId,
        variant: Option<&str>,
    ) -> Option<&'i HashMap<String, Ty>> {
        let index = self.index;
        let def = index.types.get(id)?;
        match variant {
            Some(variant) => def.variants.get(variant).map(|fields| &fields.0),
            None => Some(&def.fields.0),
        }
    }

    /// The type, and the variant of it, that a constructor's or a pattern's head names.
    pub(super) fn constructed(&self, head: Node<'t>) -> Option<(TypeId, Option<String>)> {
        if self.place.src.text(head) == "Self"
            && let Some(Ty::Own(id, _)) = &self.own
        {
            return Some((*id, None));
        }
        self.constructed_by(self.reader().path(head, Space::Value))
            .or_else(|| self.constructed_by(self.reader().path(head, Space::Type)))
    }

    fn constructed_by(&self, path: Path) -> Option<(TypeId, Option<String>)> {
        match path {
            Path::Item(Def::Type(id)) => Some((id, None)),
            Path::Item(Def::Alias(at)) => match self.index.aliases.get(at)?.ty {
                Ty::Own(id, _) => Some((id, None)),
                _ => None,
            },
            Path::Variant(id, variant) => Some((id, Some(variant))),
            Path::Associated {
                on: Ty::Own(id, _),
                name,
                ..
            } if self.index.types.get(id)?.variants.contains_key(&name) => Some((id, Some(name))),
            _ => None,
        }
    }
}
