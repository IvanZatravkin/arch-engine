//! What a path names, seen from one module and block.

mod brought;
mod route;

use std::collections::{HashMap, HashSet};

use indexmap::IndexSet;

use super::sites::{Imported, ModNode, RawUse, Target, use_name};
use super::targets::{Context, Prefix, imported_origin, scope_chain};
use brought::InView;
pub(in crate::graph::rust) use route::DeadEnd;
use route::Route;

/// The same lookup for every reader of a path: through imports, re-exports and globs.
pub(in crate::graph::rust) struct Names<'a> {
    pub(super) nodes: Vec<&'a ModNode>,
    pub(super) context: &'a Context<'a>,
    /// The first nodes are files, the rest the inline modules in them.
    pub(super) files: usize,
    /// Names a module declares that exists twice under `cfg`: which one is meant is not known.
    pub(super) doubtful: HashSet<&'a str>,
    /// What `use a as b` calls `b`, wherever it is written.
    pub(super) renamed: HashMap<&'a str, Vec<&'a str>>,
}

#[derive(Clone, Debug, PartialEq)]
pub(in crate::graph::rust) enum Name {
    /// A declaration of `module`, and what the path says after it (`Type::new`, `Enum::Variant`).
    Item {
        module: usize,
        name: String,
        rest: Vec<String>,
    },
    Module(usize),
    /// More than one declaration fits; `external` adds one from outside.
    Several {
        items: Vec<(usize, String)>,
        external: bool,
    },
    External,
    Unresolved(Option<String>),
}

#[derive(Default)]
struct Matches {
    items: IndexSet<(usize, String)>,
    external: bool,
}

impl Matches {
    fn one(module: usize, name: String) -> Self {
        Self {
            items: IndexSet::from([(module, name)]),
            external: false,
        }
    }

    fn merge(&mut self, other: Matches) {
        self.items.extend(other.items);
        self.external |= other.external;
    }

    fn choose(mut self) -> Name {
        if self.items.len() + usize::from(self.external) > 1 {
            Name::Several {
                items: self.items.into_iter().collect(),
                external: self.external,
            }
        } else if self.external {
            Name::External
        } else {
            match self.items.pop() {
                Some((module, name)) => Name::Item {
                    module,
                    name,
                    rest: Vec::new(),
                },
                None => Name::Unresolved(None),
            }
        }
    }
}

impl Names<'_> {
    pub(in crate::graph::rust) fn find(
        &self,
        module: usize,
        scope: &str,
        segments: &[String],
    ) -> Name {
        match segments {
            [] => Name::Unresolved(None),
            _ if segments
                .iter()
                .any(|name| self.doubtful.contains(name.as_str())) =>
            {
                Name::Unresolved(None)
            }
            [name] => self.bare(module, name, scope),
            _ => self.longer(module, scope, segments),
        }
    }

    /// What the `use` items may bring to code in this block.
    pub(in crate::graph::rust) fn in_view<'n>(
        &'n self,
        module: usize,
        scope: &'n str,
    ) -> InView<'n> {
        InView {
            names: self,
            module,
            scope,
        }
    }

    pub(in crate::graph::rust) fn route<'n>(
        &'n self,
        at: usize,
        scope: &'n str,
        segments: &'n [String],
    ) -> Route<'n> {
        Route {
            names: self,
            at,
            scope,
            segments,
        }
    }

    /// The file that declares a module, and its name there. The root of a crate has neither.
    pub(in crate::graph::rust) fn declared(&self, module: usize) -> Option<(&str, &str)> {
        let parent = self.nodes[self.nodes[module].parent()?];
        Some((parent.file(), parent.child_name(module)?))
    }

    /// The `use` items of a module that are no re-exports: their block and their path.
    pub(in crate::graph::rust) fn imports(
        &self,
        module: usize,
    ) -> impl Iterator<Item = (&str, &[String])> {
        let uses = self.nodes[module].uses().iter().filter(|raw| !raw.public);
        uses.map(|raw| (raw.scope.as_str(), raw.segments.as_slice()))
    }

    fn resolve(&self, at: usize, raw: &RawUse) -> Target {
        self.context
            .resolve(&self.nodes, at, &raw.segments, &raw.scope)
    }

    /// Modules a file is read as: its own and the inline ones in it, by child name.
    pub(in crate::graph::rust) fn child(&self, module: usize, name: &str) -> Option<usize> {
        self.nodes[module].child(name)
    }

    /// File modules, in module order; inline ones are reached through `child`.
    pub(in crate::graph::rust) fn files(&self) -> impl Iterator<Item = (usize, &str)> {
        self.nodes[..self.files]
            .iter()
            .map(|node| node.file())
            .enumerate()
    }

    /// The file a module, inline or not, is written in.
    pub(in crate::graph::rust) fn file(&self, module: usize) -> &str {
        self.nodes[module].file()
    }

    /// The scope of the module's own items.
    pub(in crate::graph::rust) fn scope(&self, module: usize) -> &str {
        self.nodes[module].scope()
    }

    /// The names a declaration may have that some `use` calls `name`, through every renaming.
    pub(in crate::graph::rust) fn written_as<'n>(&'n self, name: &'n str) -> Vec<&'n str> {
        let mut found = vec![name];
        let mut at = 0;
        while let Some(shown) = found.get(at) {
            let renamed = self.renamed.get(shown).into_iter().flatten().copied();
            let new: Vec<_> = renamed.filter(|name| !found.contains(name)).collect();
            found.extend(new);
            at += 1;
        }
        found
    }

    /// Whether code in module `from` can name an item of module `to`: same crate or a dependency.
    pub(in crate::graph::rust) fn reaches(&self, from: usize, to: usize) -> bool {
        match (
            self.nodes[from].crate_manifest(),
            self.nodes[to].crate_manifest(),
        ) {
            (Some(from), Some(to)) => from == to || self.context.depends(from, to),
            _ => true,
        }
    }

    fn longer(&self, at: usize, scope: &str, segments: &[String]) -> Name {
        match self.context.prefix(&self.nodes, at, segments, scope) {
            Prefix::Outcome(Target::External) => {
                self.by_head(at, scope, segments).unwrap_or_else(|| {
                    // an imported name without a declaration may be written by a macro
                    if self.in_view(at, scope).might_hide(&segments[0]) {
                        Name::Unresolved(None)
                    } else {
                        Name::External
                    }
                })
            }
            Prefix::Outcome(Target::Unresolved(reason)) => self
                .by_head(at, scope, segments)
                .or_else(|| {
                    let (at, rest) = self.route(at, scope, segments).behind_glob()?;
                    Some(self.longer(at, self.scope(at), &rest))
                })
                .unwrap_or(Name::Unresolved(reason)),
            Prefix::Outcome(Target::Module(target)) => Name::Module(target),
            Prefix::Outcome(
                Target::Item { name, target } | Target::Unverified { name, target },
            ) => self.member(target, &name, &[]),
            Prefix::Imported {
                name,
                remaining,
                target,
                ..
            } => self.member(target, &name, remaining.get(1..).unwrap_or_default()),
            Prefix::Module {
                current,
                mut remaining,
            } => {
                if remaining.len() >= 2 && remaining.last().is_some_and(|last| last == "self") {
                    remaining = &remaining[..remaining.len() - 1];
                }
                match remaining.split_first() {
                    Some((symbol, rest)) => self.member(current, symbol, rest),
                    None => {
                        let item = self.route(at, scope, segments).beside();
                        item.unwrap_or(Name::Module(current))
                    }
                }
            }
        }
    }

    /// `symbol` as module `at` offers it to a path, with the segments after it.
    fn member(&self, at: usize, symbol: &str, rest: &[String]) -> Name {
        let mut found = self.exports_of(at, symbol);
        let node = self.nodes[at];
        // `#[macro_export]` puts a macro at the crate root, wherever it is written.
        if found.items.is_empty() && !found.external && node.parent().is_none() {
            found.items.extend(
                self.nodes
                    .iter()
                    .enumerate()
                    .filter(|(_, other)| other.root() == at && other.has_exported_macro(symbol))
                    .map(|(other, _)| (other, symbol.to_string())),
            );
        }
        match found.choose() {
            Name::Item { module, name, .. } => Name::Item {
                module,
                name,
                rest: rest.to_vec(),
            },
            Name::Unresolved(_) => {
                Name::Unresolved(Some(format!("{symbol} is not a known module or item")))
            }
            other => other,
        }
    }

    /// A path whose first segment is a type that only a glob brings, or an imported outside name.
    fn by_head(&self, at: usize, scope: &str, segments: &[String]) -> Option<Name> {
        let (head, rest) = segments.split_first()?;
        if matches!(head.as_str(), "::" | "crate" | "self" | "super") {
            return None;
        }
        let is_type = |module: usize, name: &str| self.nodes[module].has_local_type(name);
        match self.bare(at, head, scope) {
            Name::Item { module, name, .. } if is_type(module, &name) => Some(Name::Item {
                module,
                name,
                rest: rest.to_vec(),
            }),
            Name::Several { items, external }
                if items.iter().any(|(module, name)| is_type(*module, name)) =>
            {
                Some(Name::Several { items, external })
            }
            Name::External if !self.in_view(at, scope).might_hide(head) => Some(Name::External),
            _ => None,
        }
    }

    fn glob_exports(&self, at: usize, name: &str, seen: &mut HashSet<(usize, String)>) -> Matches {
        let mut found = Matches::default();
        if !seen.insert((at, name.to_string())) {
            return found;
        }
        let node = self.nodes[at];
        if node.has_local_decl(name) || node.has_exported_macro(name) {
            found.items.insert((at, name.to_string()));
        }
        found.external |= node.reexports_external(name);
        if let Some(imported) = node.imported(name).filter(|imp| !imp.is_module) {
            let target = self.nodes[imported.target];
            match imported_origin(&self.nodes, imported.target, &imported.item_name) {
                Some(origin) if origin.unverified => {
                    found.merge(self.glob_exports(origin.origin, &origin.item, seen));
                }
                Some(origin) => {
                    found.items.insert((origin.origin, origin.item));
                }
                None => {
                    found.external |= target.reexports_external(&imported.item_name);
                }
            }
        }
        for raw in node
            .uses()
            .iter()
            .filter(|raw| raw.public && raw.is_wildcard)
        {
            self.glob_use(at, raw, name, seen, &mut found);
        }
        found
    }

    fn glob_use(
        &self,
        at: usize,
        raw: &RawUse,
        name: &str,
        seen: &mut HashSet<(usize, String)>,
        found: &mut Matches,
    ) {
        match self.resolve(at, raw) {
            Target::External => found.external = true,
            Target::Module(target) => found.merge(self.glob_exports(target, name, seen)),
            Target::Item { .. } | Target::Unverified { .. } | Target::Unresolved(_) => {}
        }
    }

    fn exports_of(&self, at: usize, name: &str) -> Matches {
        self.glob_exports(at, name, &mut HashSet::new())
    }

    /// What an imported item stands for, when the import reaches it through `target`.
    fn follow(&self, imported: &Imported) -> Option<Matches> {
        let origin = imported_origin(&self.nodes, imported.target, &imported.item_name);
        if imported.unverified || origin.as_ref().is_some_and(|origin| origin.unverified) {
            let (base, item) = origin.map_or_else(
                || (imported.target, imported.item_name.clone()),
                |origin| (origin.origin, origin.item),
            );
            return Some(self.exports_of(base, &item));
        }
        origin.map(|origin| Matches::one(origin.origin, origin.item))
    }

    /// A name written on its own.
    fn bare(&self, at: usize, name: &str, scope: &str) -> Name {
        let node = self.nodes[at];
        if node.has_local_decl(name) || node.has_exported_macro(name) {
            return Matches::one(at, name.to_string()).choose();
        }
        let external = |imported: &Imported| {
            self.nodes[imported.target].reexports_external(&imported.item_name)
        };
        let scopes: Vec<&str> = scope_chain(scope).collect();
        let local = scopes
            .iter()
            .find_map(|scope| node.scoped_imported(scope, name));
        if let Some(imported) = local {
            return match self.follow(imported) {
                Some(found) => found.choose(),
                None if external(imported) => Name::External,
                None => Name::Unresolved(None),
            };
        }
        if let Some(imported) = node.imported(name).filter(|imp| !imp.is_module) {
            return self
                .follow(imported)
                .unwrap_or_else(|| Matches {
                    external: external(imported),
                    ..Matches::default()
                })
                .choose();
        }
        let exact_external = node.uses().iter().any(|raw| {
            !raw.is_wildcard
                && use_name(raw) == Some(name)
                && scopes.contains(&raw.scope.as_str())
                && matches!(self.resolve(at, raw), Target::External)
        });
        if exact_external {
            return Name::External;
        }
        let mut found = Matches::default();
        for raw in node
            .uses()
            .iter()
            .filter(|raw| raw.is_wildcard && scopes.contains(&raw.scope.as_str()))
        {
            self.glob_use(at, raw, name, &mut HashSet::new(), &mut found);
        }
        found.choose()
    }
}
