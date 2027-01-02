//! What a path names: the item, the member of a type, or a certain way outside.

use tree_sitter::Node;

use super::super::super::macros::READABLE;
use super::super::super::syntax::{field_text, named_children};
use super::super::super::uses::{Name, path_segments, scope_chain};
use super::super::index::{Def, Space};
use super::super::std_names::is_number;
use super::super::ty::{Ty, TypeId, outside};
use super::{Path, Reader};

/// `num` is no name the language has, but the table of methods uses it.
fn is_primitive(name: &str) -> bool {
    matches!(name, "bool" | "char" | "str") || (name != "num" && is_number(name))
}

/// Types and traits every module sees without a `use`.
const PRELUDE_TYPES: &[&str] = &[
    "Option",
    "Result",
    "Vec",
    "String",
    "Box",
    "ToString",
    "ToOwned",
    "Clone",
    "Copy",
    "Default",
    "Drop",
    "Fn",
    "FnMut",
    "FnOnce",
    "From",
    "Into",
    "TryFrom",
    "TryInto",
    "AsRef",
    "AsMut",
    "Iterator",
    "IntoIterator",
    "DoubleEndedIterator",
    "ExactSizeIterator",
    "Extend",
    "FromIterator",
    "PartialEq",
    "Eq",
    "PartialOrd",
    "Ord",
    "Send",
    "Sync",
    "Sized",
    "Unpin",
    "Future",
    "IntoFuture",
];

const PRELUDE_VALUES: &[&str] = &[
    "Some",
    "None",
    "Ok",
    "Err",
    "drop",
    "size_of",
    "size_of_val",
    "align_of",
    "align_of_val",
];

/// Besides the readable ones.
const STD_MACROS: &[&str] = &[
    "cfg",
    "column",
    "compile_error",
    "concat",
    "env",
    "file",
    "include",
    "include_bytes",
    "include_str",
    "line",
    "module_path",
    "option_env",
    "stringify",
    "thread_local",
];

/// One declaration, or `#[cfg]` alternates of it.
fn several(defs: Vec<Def>) -> Path {
    match defs.as_slice() {
        [only] => Path::Item(*only),
        _ => Path::Several(defs),
    }
}

impl<'t> Reader<'_, 't> {
    pub(in crate::graph::rust::types) fn path(&self, node: Node<'t>, space: Space) -> Path {
        self.path_at(node, space, &mut Vec::new())
    }

    fn path_at(&self, node: Node<'t>, space: Space, aliases: &mut Vec<usize>) -> Path {
        let inner = match node.kind() {
            "generic_type" | "generic_type_with_turbofish" => node.child_by_field_name("type"),
            "generic_function" => node.child_by_field_name("function"),
            _ => None,
        };
        if let Some(inner) = inner {
            return self.path_at(inner, space, aliases);
        }
        let qualifier = node.child_by_field_name("path");
        if let Some(bracketed) = qualifier.filter(|path| path.kind() == "bracketed_type") {
            return self.qualified(bracketed, node, aliases);
        }
        let segments = path_segments(self.place.src, node);
        self.segments_path(&segments, space, aliases)
    }

    pub(super) fn segments_path(
        &self,
        segments: &[String],
        space: Space,
        aliases: &mut Vec<usize>,
    ) -> Path {
        let (module, scope) = (self.place.module, &self.place.scope);
        match segments {
            [] => Path::Unknown(None),
            [own] if own == "Self" => match self.own {
                Some(Ty::Own(id, _)) => Path::Item(Def::Type(*id)),
                _ => Path::Unknown(None),
            },
            [name] => {
                let outermost = self.names.scope(module);
                let blocks = scope_chain(scope).take_while(|block| *block != outermost);
                for block in blocks {
                    if let Some(found) = self.in_block(block, name, space, aliases) {
                        return found;
                    }
                    if self.index.may_import(module, block) || self.lost_glob(block) {
                        return Path::Unknown(None);
                    }
                }
                let here = self.index.declared(module, outermost, name, space);
                if !here.is_empty() {
                    return several(here);
                }
                let imported = || self.names.in_view(module, outermost).brought(name, false);
                if self.index.may_import(module, outermost) && imported().is_empty() {
                    return Path::Unknown(None);
                }
                let found = self.names.find(module, outermost, segments);
                match self.found(found, segments, space, aliases) {
                    // the variants of an enum
                    Path::Unknown(reason) => self
                        .by_glob(outermost, name, space, aliases)
                        .unwrap_or(Path::Unknown(reason)),
                    found => found,
                }
            }
            [head, rest @ ..] if head == "Self" => match (self.own, rest) {
                (Some(own), [name]) => self.member(own.clone(), name),
                _ => Path::Unknown(None),
            },
            [head, name] if self.generics.contains_key(head.as_str()) => Path::Associated {
                on: self.generics[head.as_str()].clone(),
                through: None,
                name: name.clone(),
            },
            [head, rest @ ..] => {
                if !matches!(head.as_str(), "crate" | "self" | "super" | "::") {
                    let heads = self.index.declared(module, scope, head, Space::Type);
                    if !heads.is_empty() {
                        return self.under(heads, rest, aliases);
                    }
                }
                let found = self.names.find(module, scope, segments);
                self.found(found, segments, space, aliases)
            }
        }
    }

    /// What one block gives a name: its declarations and named imports, then its globs. An
    /// import that brings only a type says nothing about a value.
    fn in_block(
        &self,
        block: &str,
        name: &str,
        space: Space,
        aliases: &mut Vec<usize>,
    ) -> Option<Path> {
        let here = self
            .index
            .declared_in(self.place.module, block, name, space);
        if !here.is_empty() {
            return Some(several(here));
        }
        for path in self
            .names
            .in_view(self.place.module, block)
            .brought(name, false)
        {
            let mut reads = |space| match path.as_slice() {
                // `use name;` would lead back here
                [_] => {
                    let (module, outermost) =
                        (self.place.module, self.names.scope(self.place.module));
                    self.found(
                        self.names.find(module, outermost, &path),
                        &path,
                        space,
                        aliases,
                    )
                }
                _ => self.segments_path(&path, space, aliases),
            };
            let found = reads(space);
            let elsewhere = matches!(found, Path::Unknown(_))
                && [Space::Type, Space::Value, Space::Macro]
                    .into_iter()
                    .any(|other| {
                        other != space && matches!(reads(other), Path::Item(_) | Path::Several(_))
                    });
            if !elsewhere {
                return Some(found);
            }
        }
        self.by_glob(block, name, space, aliases)
    }

    /// Whether this block has a glob that leads nowhere known, so that it may bring any name.
    fn lost_glob(&self, block: &str) -> bool {
        let module = self.place.module;
        let globs = self.names.in_view(module, block).brought("", true);
        globs.iter().any(|path| {
            let [path @ .., _] = path.as_slice() else {
                return false;
            };
            let head = path.first().map_or("", String::as_str);
            let here = self
                .index
                .declared(module, &self.place.scope, head, Space::Type);
            let found = self.names.find(module, &self.place.scope, path);
            here.is_empty() && matches!(found, Name::Unresolved(_))
        })
    }

    fn by_glob(
        &self,
        block: &str,
        name: &str,
        space: Space,
        aliases: &mut Vec<usize>,
    ) -> Option<Path> {
        let mut defs = Vec::new();
        let mut variants = Vec::new();
        for path in self
            .names
            .in_view(self.place.module, block)
            .brought(name, true)
        {
            match self.segments_path(&path, space, aliases) {
                Path::Item(def) => defs.push(def),
                Path::Several(all) => defs.extend(all),
                Path::Variant(id, _) if !variants.contains(&id) => variants.push(id),
                _ => {}
            }
        }
        match (variants.as_slice(), defs.is_empty()) {
            ([], true) => None,
            ([id], true) => Some(Path::Variant(*id, name.to_string())),
            _ => {
                defs.extend(variants.into_iter().map(Def::Type));
                let mut seen = std::collections::HashSet::new();
                defs.retain(|def| seen.insert(*def));
                Some(several(defs))
            }
        }
    }

    /// `<T>::name` and `<T as Trait>::name`.
    fn qualified(&self, bracketed: Node<'t>, path: Node<'t>, aliases: &mut Vec<usize>) -> Path {
        let (Some(name), Some(inner)) = (
            field_text(self.place.src, path, "name"),
            named_children(bracketed).into_iter().next(),
        ) else {
            return Path::Unknown(None);
        };
        let (written, named_trait) = match inner.kind() {
            "qualified_type" => (
                inner.child_by_field_name("type"),
                inner.child_by_field_name("alias"),
            ),
            _ => (Some(inner), None),
        };
        let on = written.map_or(Ty::Unknown, |written| self.ty_at(written, aliases));
        let through = match named_trait.map(|written| self.ty_at(written, aliases)) {
            Some(Ty::Bound { traits, .. }) if traits.len() == 1 => Some(traits[0]),
            // The outside trait's method, not the type's own one of the same name.
            Some(_) if matches!(on, Ty::Own(..)) => return Path::Unknown(None),
            _ => None,
        };
        Path::Associated {
            on,
            through,
            name: name.to_string(),
        }
    }

    fn found(
        &self,
        found: Name,
        segments: &[String],
        space: Space,
        aliases: &mut Vec<usize>,
    ) -> Path {
        match found {
            Name::Item { module, name, rest } => {
                let wanted = if rest.is_empty() { space } else { Space::Type };
                let scope = self.names.scope(module);
                let defs = self.index.declared(module, scope, &name, wanted);
                if defs.is_empty() {
                    Path::Unknown(None)
                } else if rest.is_empty() {
                    several(defs)
                } else {
                    self.under(defs, &rest, aliases)
                }
            }
            Name::Module(_) => Path::Unknown(None),
            Name::Several { items, .. } => {
                let defs: Vec<Def> = items
                    .iter()
                    .flat_map(|(module, name)| {
                        let scope = self.names.scope(*module);
                        self.index.declared(*module, scope, name, space)
                    })
                    .collect();
                if defs.is_empty() {
                    Path::Unknown(None)
                } else {
                    Path::Several(defs)
                }
            }
            Name::External => self.external(segments, space),
            Name::Unresolved(reason) => self.unfound(segments, space, reason),
        }
    }

    /// What follows a type, trait or alias.
    fn under(&self, heads: Vec<Def>, rest: &[String], aliases: &mut Vec<usize>) -> Path {
        match (heads.as_slice(), rest) {
            ([Def::Type(id)], [name]) => self.member(self.blank(*id), name),
            ([Def::Trait(id)], [name]) => Path::Associated {
                on: self.bound_by(*id),
                through: Some(*id),
                name: name.clone(),
            },
            ([Def::Alias(id)], [name]) => match self.alias(*id, &[], aliases) {
                Ty::Unknown => Path::Unknown(None),
                on => self.member(on, name),
            },
            ([_, _, ..], _) => Path::Several(heads),
            _ => Path::Unknown(None),
        }
    }

    /// A struct or enum of which no argument is known.
    fn blank(&self, id: TypeId) -> Ty {
        Ty::Own(id, vec![Ty::Unknown; self.index.types[id].generics.len()])
    }

    fn member(&self, on: Ty, name: &str) -> Path {
        match on {
            Ty::Own(id, _) if self.index.types[id].variants.contains_key(name) => {
                Path::Variant(id, name.to_string())
            }
            on => Path::Associated {
                on,
                through: None,
                name: name.to_string(),
            },
        }
    }

    /// A path that certainly leads outside. A capitalised segment before a value is its type.
    fn external(&self, segments: &[String], space: Space) -> Path {
        let (module, scope) = (self.place.module, &self.place.scope);
        match segments {
            [.., owner, name] if space == Space::Value && owner.starts_with(char::is_uppercase) => {
                let head = &segments[..segments.len() - 1];
                let owner = self.names.in_view(module, scope).outside_name(head);
                Path::Associated {
                    on: outside(&owner, Vec::new()),
                    through: None,
                    name: name.clone(),
                }
            }
            _ => Path::Outside(self.names.in_view(module, scope).outside_name(segments)),
        }
    }

    /// A path the module tree does not know: outside only for what the language itself provides.
    fn unfound(&self, segments: &[String], space: Space, reason: Option<String>) -> Path {
        let (module, scope) = (self.place.module, &self.place.scope);
        let visible = |name: &String| !self.names.in_view(module, scope).might_hide(name);
        let listed = |list: &[&str], name: &String| list.contains(&name.as_str());
        let on_type = |owner: &String, name: &String| Path::Associated {
            on: outside(owner, Vec::new()),
            through: None,
            name: name.clone(),
        };
        match segments {
            [owner, name] if is_primitive(owner) => on_type(owner, name),
            [owner, name] if listed(PRELUDE_TYPES, owner) && visible(owner) => on_type(owner, name),
            [name] => {
                let provided = match space {
                    Space::Type => listed(PRELUDE_TYPES, name) || is_primitive(name),
                    Space::Value => listed(PRELUDE_VALUES, name),
                    Space::Macro => {
                        (listed(STD_MACROS, name) || listed(READABLE, name))
                            && !self.index.macros.iter().any(|own| own.name == *name)
                    }
                };
                if provided && visible(name) {
                    Path::Outside(name.clone())
                } else {
                    Path::Unknown(reason)
                }
            }
            _ => Path::Unknown(reason),
        }
    }
}
