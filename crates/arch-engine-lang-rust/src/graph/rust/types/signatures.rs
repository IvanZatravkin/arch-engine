//! Written types and bounds, read into type values; `paths` reads what a path names and `fill`
//! completes the index with both.

mod fill;
mod paths;

use std::sync::Arc;

use tree_sitter::Node;

use super::super::syntax::{Src, children, field_text, is_comment, named_children};
use super::super::uses::{Names, path_segments};
use super::index::{Def, Index, Place, Space};
use super::std_names::{self, ITERATOR};
use super::ty::{Generics, TraitId, Ty, outside};

pub(super) use fill::fill;

/// Aliases that name each other stop here.
const ALIAS_DEPTH: usize = 12;

const ITERATOR_TRAITS: &[&str] = &[
    "Iterator",
    "IntoIterator",
    "ExactSizeIterator",
    "DoubleEndedIterator",
    "ParallelIterator",
];

/// What a path names.
#[derive(Clone, Debug, PartialEq)]
pub(super) enum Path {
    Item(Def),
    /// `Enum::Variant`.
    Variant(super::ty::TypeId, String),
    /// `Type::name`, `Trait::name`, `Self::name`, `<T as Trait>::name`.
    Associated {
        on: Ty,
        through: Option<TraitId>,
        name: String,
    },
    /// Several declarations fit, `#[cfg]` alternates included.
    Several(Vec<Def>),
    /// Certain: a dependency or the standard library.
    Outside(String),
    Unknown(Option<String>),
}

/// The reader of types in one place. `own` is what `Self` means there.
pub(super) struct Reader<'i, 't> {
    pub index: &'i Index<'t>,
    pub names: &'i Names<'i>,
    pub place: &'i Place<'t>,
    pub generics: &'i Generics,
    pub own: Option<&'i Ty>,
}

pub(super) fn reader<'i, 't>(
    index: &'i Index<'t>,
    names: &'i Names<'i>,
    place: &'i Place<'t>,
    generics: &'i Generics,
    own: Option<&'i Ty>,
) -> Reader<'i, 't> {
    Reader {
        index,
        names,
        place,
        generics,
        own,
    }
}

impl<'t> Reader<'_, 't> {
    pub(super) fn ty(&self, node: Node<'t>) -> Ty {
        self.ty_at(node, &mut Vec::new())
    }

    /// The type parameters an item declares, with their bounds, added to `generics`.
    pub(super) fn parameters(&self, item: Node<'t>, generics: &mut Generics) {
        let src = self.place.src;
        let mut bounds: Vec<(Arc<str>, Vec<Node<'t>>)> = Vec::new();
        let declared = item.child_by_field_name("type_parameters");
        for parameter in declared.map(named_children).unwrap_or_default() {
            let Some(name) = field_text(src, parameter, "name") else {
                continue;
            };
            match parameter.kind() {
                "type_parameter" => {
                    let written = parameter.child_by_field_name("bounds");
                    bounds.push((name.into(), written.into_iter().collect()));
                }
                "const_parameter" => {
                    generics.insert(name.into(), Ty::Unknown);
                }
                _ => {}
            }
        }
        for (name, _) in &bounds {
            let unbound = Ty::Bound {
                name: name.clone(),
                traits: Vec::new(),
                complete: true,
            };
            generics.insert(name.clone(), unbound);
        }
        where_clauses(src, item, generics, &mut bounds);
        for (name, written) in bounds {
            let (mut traits, mut complete) = match generics.get(&name) {
                Some(Ty::Bound {
                    traits, complete, ..
                }) => (traits.clone(), *complete),
                _ => (Vec::new(), true),
            };
            let mut shaped = None;
            for bound in written {
                let known = generics.clone();
                let reader = Reader {
                    generics: &known,
                    ..*self
                };
                match reader.bounds(bound, &mut Vec::new()) {
                    Ty::Bound {
                        traits: found,
                        complete: all,
                        ..
                    } => {
                        traits.extend(found);
                        complete &= all;
                    }
                    // `Fn(..)` and iterators say more than a trait's name.
                    other => shaped = Some(other),
                }
            }
            let bound = Ty::Bound {
                name: name.clone(),
                traits,
                complete,
            };
            generics.insert(name, shaped.unwrap_or(bound));
        }
    }

    fn ty_at(&self, node: Node<'t>, aliases: &mut Vec<usize>) -> Ty {
        match node.kind() {
            "reference_type" => self.field_type(node, "type", aliases),
            "pointer_type" => Ty::Raw(Box::new(self.field_type(node, "type", aliases))),
            "array_type" => outside("array", vec![self.field_type(node, "element", aliases)]),
            "tuple_type" => Ty::Tuple(self.listed(node, aliases)),
            "unit_type" => Ty::Tuple(Vec::new()),
            "function_type" => self.function_type(node, aliases),
            "abstract_type" | "dynamic_type" | "bounded_type" => self.bounds(node, aliases),
            "primitive_type" => outside(self.place.src.text(node), Vec::new()),
            "type_identifier"
            | "identifier"
            | "self"
            | "scoped_type_identifier"
            | "scoped_identifier"
            | "generic_type" => self.named(node, aliases),
            _ => Ty::Unknown,
        }
    }

    fn field_type(&self, node: Node<'t>, field: &str, aliases: &mut Vec<usize>) -> Ty {
        node.child_by_field_name(field)
            .map_or(Ty::Unknown, |written| self.ty_at(written, aliases))
    }

    /// A tuple's or an argument list's types. `_` is no named node.
    fn listed(&self, list: Node<'t>, aliases: &mut Vec<usize>) -> Vec<Ty> {
        let read = |slot: Node<'t>| match slot.is_named() {
            true => self.ty_at(slot, aliases),
            false => Ty::Unknown,
        };
        positional(list, None).into_iter().map(read).collect()
    }

    fn function_type(&self, node: Node<'t>, aliases: &mut Vec<usize>) -> Ty {
        let written = node.child_by_field_name("parameters");
        let parameters = written
            .map(named_children)
            .unwrap_or_default()
            .into_iter()
            .map(|parameter| match parameter.kind() {
                "parameter" => self.field_type(parameter, "type", aliases),
                _ => self.ty_at(parameter, aliases),
            })
            .collect();
        let result = node
            .child_by_field_name("return_type")
            .map_or(Ty::Tuple(Vec::new()), |result| self.ty_at(result, aliases));
        Ty::Function(parameters, Box::new(result))
    }

    /// A type written as a name, with or without arguments.
    fn named(&self, node: Node<'t>, aliases: &mut Vec<usize>) -> Ty {
        let (head, arguments) = match node.kind() {
            "generic_type" => (
                node.child_by_field_name("type"),
                node.child_by_field_name("type_arguments"),
            ),
            _ => (Some(node), None),
        };
        // `<T as Trait>::Name` is an associated type, which is not followed.
        let Some(head) = head.filter(|head| {
            head.child_by_field_name("path")
                .is_none_or(|path| path.kind() != "bracketed_type")
        }) else {
            return Ty::Unknown;
        };
        let segments = path_segments(self.place.src, head);
        match segments.as_slice() {
            [] => return Ty::Unknown,
            [own] if own == "Self" => return self.own.cloned().unwrap_or_default(),
            [name] => {
                if let Some(found) = self.generics.get(name.as_str()) {
                    return found.clone();
                }
            }
            [first, ..] if first == "Self" || self.generics.contains_key(first.as_str()) => {
                return Ty::Unknown;
            }
            _ => {}
        }
        let mut arguments = arguments.map_or_else(Vec::new, |list| self.listed(list, aliases));
        match self.segments_path(&segments, Space::Type, aliases) {
            Path::Item(Def::Type(id)) => {
                arguments.resize(self.index.types[id].generics.len(), Ty::Unknown);
                Ty::Own(id, arguments)
            }
            Path::Item(Def::Trait(id)) => self.bound_by(id),
            Path::Item(Def::Alias(id)) => self.alias(id, &arguments, aliases),
            Path::Outside(name) => outside(&name, arguments),
            _ => Ty::Unknown,
        }
    }

    /// A value known only to implement the trait. A supertrait that is not known leaves room
    /// for more methods.
    fn bound_by(&self, id: TraitId) -> Ty {
        Ty::Bound {
            name: "".into(),
            traits: vec![id],
            complete: !self.index.traits[id].open,
        }
    }

    /// What an alias stands for with these arguments, read where the alias is written.
    fn alias(&self, id: usize, arguments: &[Ty], aliases: &mut Vec<usize>) -> Ty {
        if aliases.contains(&id) || aliases.len() >= ALIAS_DEPTH {
            return Ty::Unknown;
        }
        let written = &self.index.aliases[id];
        let Some(target) = written.node.child_by_field_name("type") else {
            return Ty::Unknown;
        };
        let generics: Generics = declared_parameters(written.place.src, written.node)
            .into_iter()
            .enumerate()
            .map(|(at, name)| (name, arguments.get(at).cloned().unwrap_or_default()))
            .collect();
        let reader = reader(self.index, self.names, &written.place, &generics, None);
        aliases.push(id);
        let found = reader.ty_at(target, aliases);
        aliases.pop();
        found
    }

    /// What `impl A + B`, `dyn A` or `T: A + B` lets a caller do.
    fn bounds(&self, node: Node<'t>, aliases: &mut Vec<usize>) -> Ty {
        let mut written = vec![node];
        let mut traits = Vec::new();
        let mut complete = true;
        // a function or an iterator
        let mut special = None;
        let mut at = 0;
        while let Some(&bound) = written.get(at) {
            at += 1;
            match bound.kind() {
                "trait_bounds" | "bounded_type" | "tuple_type" => {
                    written.extend(named_children(bound));
                }
                "abstract_type" | "dynamic_type" => {
                    written.extend(bound.child_by_field_name("trait"));
                }
                "higher_ranked_trait_bound" => {
                    written.extend(bound.child_by_field_name("type"));
                }
                "lifetime"
                | "removed_trait_bound"
                | "use_bounds"
                | "for_lifetimes"
                | "type_parameters"
                | "line_comment"
                | "block_comment" => {}
                "function_type" => special = Some(self.function_type(bound, aliases)),
                _ => {
                    if let Some(item) = self.iterator_item(bound, aliases) {
                        special.get_or_insert_with(|| outside(ITERATOR, vec![item]));
                        continue;
                    }
                    match self.named(bound, aliases) {
                        Ty::Bound {
                            name,
                            traits: found,
                            complete: all,
                        } if name.is_empty() => {
                            traits.extend(found);
                            complete &= all;
                        }
                        // such a trait leads to no method of the repository
                        Ty::Outside(name, _) if std_names::leads_nowhere(&name) => {}
                        _ => complete = false,
                    }
                }
            }
        }
        match special {
            Some(special) if traits.is_empty() && complete => special,
            Some(_) => Ty::Unknown,
            None => Ty::Bound {
                name: "".into(),
                traits,
                complete,
            },
        }
    }

    /// The item type of a bound that names an iterator trait from outside.
    fn iterator_item(&self, bound: Node<'t>, aliases: &mut Vec<usize>) -> Option<Ty> {
        let segments = path_segments(self.place.src, bound);
        if !ITERATOR_TRAITS.contains(&segments.last()?.as_str())
            || matches!(
                self.segments_path(&segments, Space::Type, aliases),
                Path::Item(_) | Path::Several(_)
            )
        {
            return None;
        }
        let item = bound
            .child_by_field_name("type_arguments")
            .map(named_children)
            .unwrap_or_default()
            .into_iter()
            .find(|argument| {
                argument.kind() == "type_binding"
                    && field_text(self.place.src, *argument, "name") == Some("Item")
            });
        Some(item.map_or(Ty::Unknown, |item| self.field_type(item, "type", aliases)))
    }
}

/// `where T: Bound` for a parameter of this item or of the item around it.
fn where_clauses<'t>(
    src: Src<'_>,
    item: Node<'t>,
    generics: &Generics,
    bounds: &mut Vec<(Arc<str>, Vec<Node<'t>>)>,
) {
    let clauses = named_children(item)
        .into_iter()
        .filter(|child| child.kind() == "where_clause");
    for predicate in clauses.flat_map(named_children) {
        let (Some(left), Some(bound)) = (
            field_text(src, predicate, "left"),
            predicate.child_by_field_name("bounds"),
        ) else {
            continue;
        };
        if let Some((_, written)) = bounds.iter_mut().find(|(name, _)| &**name == left) {
            written.push(bound);
        } else if let Some((name, Ty::Bound { .. })) = generics.get_key_value(left) {
            bounds.push((name.clone(), vec![bound]));
        }
    }
}

/// Names of the type and constant parameters, in the order arguments are given.
fn declared_parameters(src: Src<'_>, item: Node<'_>) -> Vec<Arc<str>> {
    item.child_by_field_name("type_parameters")
        .map(named_children)
        .unwrap_or_default()
        .into_iter()
        .filter(|parameter| matches!(parameter.kind(), "type_parameter" | "const_parameter"))
        .filter_map(|parameter| field_text(src, parameter, "name"))
        .map(Arc::from)
        .collect()
}

/// The items between the delimiters of a list, counted by commas: `_` is not a named node, so
/// counting nodes would shift every position after it. `head` is left out.
pub(super) fn positional<'t>(node: Node<'t>, head: Option<Node<'t>>) -> Vec<Node<'t>> {
    let mut slots = Vec::new();
    let mut open = false;
    let mut filled = false;
    for child in children(node) {
        if head.is_some_and(|head| head.id() == child.id()) || is_comment(child) {
            continue;
        }
        match child.kind() {
            "(" | "[" | "|" | "<" if !open => open = true,
            ")" | "]" | "|" | ">" => break,
            "," => filled = false,
            "attribute_item" | "mutable_specifier" | "lifetime" | "type_binding" => {}
            _ if open && !filled => {
                slots.push(child);
                filled = true;
            }
            _ => {}
        }
    }
    slots
}
