//! Fields, parameters, results, traits of types and the method tables of the index.

mod impls;

use std::collections::HashMap;

use tree_sitter::Node;

use super::super::super::syntax::{Src, field_text, named_children};
use super::super::super::uses::Names;
use super::super::index::{Fields, Index, Place};
use super::super::ty::{Generics, Ty, TypeId};
use super::{Reader, declared_parameters, reader};

pub(in crate::graph::rust::types) fn fill(index: &mut Index<'_>, names: &Names<'_>) {
    supertraits(index);
    type_definitions(index, names);
    written_types(index, names);
    impls::register(index, names);
}

/// Supertraits are not read: a trait that has any leaves open what its bound gives.
fn supertraits(index: &mut Index<'_>) {
    for def in &mut index.traits {
        def.open = named_children(def.node)
            .iter()
            .any(|child| matches!(child.kind(), "trait_bounds" | "where_clause"));
    }
}

struct TypeBody {
    fields: Fields,
    variants: HashMap<String, Fields>,
}

fn type_definitions(index: &mut Index<'_>, names: &Names<'_>) {
    // Arguments are counted against these, so all are known before any type is read.
    for def in &mut index.types {
        def.generics = declared_parameters(def.place.src, def.node);
    }
    for id in 0..index.types.len() {
        let body = type_body(index, names, id);
        let def = &mut index.types[id];
        def.fields = body.fields;
        def.variants = body.variants;
        if derives_deref(def.place.src, def.node) {
            def.target = Some(Ty::Unknown);
        }
    }
}

fn type_body(index: &Index<'_>, names: &Names<'_>, id: TypeId) -> TypeBody {
    let def = &index.types[id];
    let src = def.place.src;
    let none = Generics::new();
    let mut generics = Generics::new();
    reader(index, names, &def.place, &none, None).parameters(def.node, &mut generics);
    let arguments = def.generics.iter();
    let own = Ty::Own(
        id,
        arguments
            .map(|name| generics.get(name).cloned().unwrap_or_default())
            .collect(),
    );
    let reader = reader(index, names, &def.place, &generics, Some(&own));
    let body = def.node.child_by_field_name("body");
    let mut found = TypeBody {
        fields: Fields::default(),
        variants: HashMap::new(),
    };
    if def.node.kind() == "enum_item" {
        for variant in body.map(named_children).unwrap_or_default() {
            if let Some(name) = field_text(src, variant, "name") {
                let fields = variant
                    .child_by_field_name("body")
                    .map_or_else(Fields::default, |body| fields(&reader, body));
                found.variants.insert(name.to_string(), fields);
            }
        }
    } else if let Some(body) = body {
        found.fields = fields(&reader, body);
    }
    found
}

fn fields<'t>(reader: &Reader<'_, 't>, list: Node<'t>) -> Fields {
    let mut found = Fields::default();
    if list.kind() == "ordered_field_declaration_list" {
        let mut cursor = list.walk();
        for (at, written) in list.children_by_field_name("type", &mut cursor).enumerate() {
            found.0.insert(at.to_string(), reader.ty(written));
        }
        return found;
    }
    for field in named_children(list) {
        if let (Some(name), Some(written)) = (
            field_text(reader.place.src, field, "name"),
            field.child_by_field_name("type"),
        ) {
            found.0.insert(name.to_string(), reader.ty(written));
        }
    }
    found
}

/// `#[derive(Deref)]` of some crate: the target is one of the fields, and which one is not read.
fn derives_deref(src: Src<'_>, item: Node<'_>) -> bool {
    std::iter::successors(item.prev_named_sibling(), Node::prev_named_sibling)
        .take_while(|node| {
            matches!(
                node.kind(),
                "attribute_item" | "line_comment" | "block_comment"
            )
        })
        .filter(|node| node.kind() == "attribute_item")
        .any(|node| src.text(node).contains("Deref"))
}

/// The declared types of constants and aliases.
fn written_types(index: &mut Index<'_>, names: &Names<'_>) {
    for id in 0..index.constants.len() {
        let written = &index.constants[id];
        index.constants[id].ty = declared_type(index, names, &written.place, written.node);
    }
    // An alias keeps its parameters as placeholders, for the use to replace.
    for id in 0..index.aliases.len() {
        let written = &index.aliases[id];
        index.aliases[id].ty = declared_type(index, names, &written.place, written.node);
    }
}

fn declared_type<'t>(
    index: &Index<'t>,
    names: &Names<'_>,
    place: &Place<'t>,
    node: Node<'t>,
) -> Ty {
    let none = Generics::new();
    let mut generics = Generics::new();
    reader(index, names, place, &none, None).parameters(node, &mut generics);
    node.child_by_field_name("type")
        .map_or(Ty::Unknown, |written| {
            reader(index, names, place, &generics, None).ty(written)
        })
}
