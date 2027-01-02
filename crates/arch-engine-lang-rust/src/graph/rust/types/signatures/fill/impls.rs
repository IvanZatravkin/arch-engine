//! What `impl` blocks add: methods and their tables, associated types and overrides.

use std::collections::HashSet;

use indexmap::IndexMap;
use tree_sitter::Node;

use super::super::super::super::syntax::{field_text, named_children};
use super::super::super::super::uses::Names;
use super::super::super::index::{Block, Index, Of, Space};
use super::super::super::ty::{Generics, ModuleId, TraitId, Ty, TypeId, substitute};
use super::super::super::{Override, TraitMethod};
use super::super::{Def, Path, reader};

enum Implemented {
    Own(TraitId),
    Outside(String),
    Unknown,
}

/// What one `impl` block says about its functions.
struct Impl {
    self_type: Ty,
    generics: Generics,
    of: Option<Implemented>,
    plain: bool,
}

/// By module and syntax node: a file read as two modules has each block twice.
type Impls = IndexMap<(ModuleId, usize), Impl>;

pub(super) fn register(index: &mut Index<'_>, names: &Names<'_>) {
    let impls = implementations(index, names);
    functions(index, names, &impls);
}

fn implementations(index: &mut Index<'_>, names: &Names<'_>) -> Impls {
    let mut impls = Impls::new();
    for id in 0..index.impls.len() {
        let block = implementation(index, names, id);
        let written = &index.impls[id];
        let key = (written.place.module, written.node.id());
        if let Ty::Own(own, _) = &block.self_type {
            associated(index, names, id, &block, *own);
        }
        if let Some(Implemented::Own(of)) = block.of {
            index.traits[of].blocks.push(Block {
                node: key.1,
                ty: block.self_type.clone(),
                plain: block.plain,
            });
        }
        index.impls[id].ty = block.self_type.clone();
        impls.insert(key, block);
    }
    impls
}

fn implementation(index: &Index<'_>, names: &Names<'_>, id: usize) -> Impl {
    let written = &index.impls[id];
    let (place, node) = (&written.place, written.node);
    let none = Generics::new();
    let mut generics = Generics::new();
    reader(index, names, place, &none, None).parameters(node, &mut generics);
    let self_type = node
        .child_by_field_name("type")
        .map_or(Ty::Unknown, |written| {
            reader(index, names, place, &generics, None).ty(written)
        });
    let reader = reader(index, names, place, &generics, Some(&self_type));
    let of =
        node.child_by_field_name("trait")
            .map(|written| match reader.path(written, Space::Type) {
                Path::Item(Def::Trait(id)) => Implemented::Own(id),
                Path::Outside(name) => Implemented::Outside(name),
                _ => Implemented::Unknown,
            });
    let plain = is_plain(node, &self_type);
    Impl {
        self_type,
        generics,
        of,
        plain,
    }
}

/// Whether the block is for every value of its type: no bound, no `where`, no reference, and
/// its arguments are parameters of the block, each once.
fn is_plain(node: Node<'_>, self_type: &Ty) -> bool {
    let bounded = node
        .child_by_field_name("type_parameters")
        .map(named_children)
        .unwrap_or_default()
        .into_iter()
        .any(|parameter| parameter.child_by_field_name("bounds").is_some());
    let conditional = named_children(node)
        .into_iter()
        .any(|child| child.kind() == "where_clause");
    let reference = node
        .child_by_field_name("type")
        .is_some_and(|written| written.kind() == "reference_type");
    let mut seen = HashSet::new();
    let free = match self_type {
        Ty::Own(_, arguments) => arguments.iter().all(
            |argument| matches!(argument, Ty::Bound { name, .. } if !name.is_empty() && seen.insert(name.clone())),
        ),
        _ => true,
    };
    !bounded && !conditional && !reference && free
}

/// `Deref::Target`, constants and the trait itself, noted on the type the block is for.
fn associated(index: &mut Index<'_>, names: &Names<'_>, id: usize, block: &Impl, own: TypeId) {
    // The block may spell the type's parameters in its own way, so what names one stays unknown.
    let none = Generics::new();
    let written = &index.impls[id];
    let place = &written.place;
    let body = written.node.child_by_field_name("body");
    let reader = reader(index, names, place, &block.generics, Some(&block.self_type));
    let mut target = None;
    let mut constants = Vec::new();
    for item in body.map(named_children).unwrap_or_default() {
        let (Some(name), Some(written)) = (
            field_text(place.src, item, "name"),
            item.child_by_field_name("type"),
        ) else {
            continue;
        };
        match item.kind() {
            "type_item" if name == "Target" => {
                target = Some(substitute(&reader.ty(written), &none))
            }
            "const_item" => {
                constants.push((name.to_string(), substitute(&reader.ty(written), &none)));
            }
            _ => {}
        }
    }
    let def = &mut index.types[own];
    def.constants.extend(constants);
    match &block.of {
        Some(Implemented::Outside(of)) if of == "Deref" => {
            if let Some(ty) = target {
                // Implementations that disagree leave the type open.
                let agreed = def.target.as_ref().is_none_or(|known| *known == ty);
                def.target = Some(if agreed { ty } else { Ty::Unknown });
            }
        }
        _ => {}
    }
}

struct Signature {
    parameters: Vec<Ty>,
    result: Ty,
    self_type: Ty,
}

fn signature(index: &Index<'_>, names: &Names<'_>, id: usize, impls: &Impls) -> Signature {
    let function = &index.functions[id];
    let (place, node) = (&function.place, function.node);
    let none = Generics::new();
    let mut generics = Generics::new();
    let mut own = None;
    if let (Some(of), Some(owner)) = (function.in_trait, function.owner) {
        reader(index, names, place, &none, None).parameters(owner, &mut generics);
        let me = Ty::Bound {
            name: "Self".into(),
            traits: vec![of],
            complete: !index.traits[of].open,
        };
        generics.insert("Self".into(), me.clone());
        own = Some(me);
    } else if let Some(block) = function
        .owner
        .and_then(|owner| impls.get(&(place.module, owner.id())))
    {
        generics.clone_from(&block.generics);
        own = Some(block.self_type.clone());
    }
    reader(index, names, place, &none, own.as_ref()).parameters(node, &mut generics);
    let reader = reader(index, names, place, &generics, own.as_ref());
    let parameters = node
        .child_by_field_name("parameters")
        .map(named_children)
        .unwrap_or_default()
        .into_iter()
        .filter(|parameter| {
            parameter.kind() == "parameter"
                && field_text(place.src, *parameter, "pattern") != Some("self")
        })
        .map(|parameter| {
            parameter
                .child_by_field_name("type")
                .map_or(Ty::Unknown, |written| reader.ty(written))
        })
        .collect();
    let result = node
        .child_by_field_name("return_type")
        .map_or(Ty::Tuple(Vec::new()), |written| reader.ty(written));
    let waits = named_children(node).into_iter().any(|child| {
        child.kind() == "function_modifiers" && place.src.text(child).contains("async")
    });
    Signature {
        parameters,
        // a call of an `async` function gives a future, which is not read
        result: if waits { Ty::Unknown } else { result },
        self_type: own.unwrap_or_default(),
    }
}

fn functions(index: &mut Index<'_>, names: &Names<'_>, impls: &Impls) {
    for id in 0..index.functions.len() {
        let signature = signature(index, names, id, impls);
        let function = &mut index.functions[id];
        function.parameters = signature.parameters;
        function.result = signature.result;
        function.self_type = signature.self_type;
        let name = function.callee.name.clone();
        index.by_name.entry(name.clone()).or_default().push(id);
        let function = &index.functions[id];
        if let Some(of) = function.in_trait {
            index.functions[id].of = Of::Trait(of);
            continue;
        }
        let Some(block) = function
            .owner
            .and_then(|owner| impls.get(&(function.place.module, owner.id())))
        else {
            continue;
        };
        if let Some(method) = overridden(index, block, &name) {
            index.overrides.push(Override {
                implementation: function.callee.clone(),
                method,
            });
        }
        let function = &mut index.functions[id];
        function.plain = block.plain;
        function.of = match block.of {
            None => Of::Inherent,
            Some(Implemented::Own(of)) => Of::Trait(of),
            Some(_) => Of::Elsewhere,
        };
    }
}

/// The trait's method a function of this block stands for.
fn overridden(index: &Index<'_>, block: &Impl, name: &str) -> Option<TraitMethod> {
    match block.of.as_ref()? {
        Implemented::Own(of) => {
            let method = *index.traits[*of].methods.get(name)?;
            Some(TraitMethod::Own(index.functions[method].callee.clone()))
        }
        Implemented::Outside(of) => Some(TraitMethod::Outside(format!("{of}::{name}"))),
        Implemented::Unknown => None,
    }
}
