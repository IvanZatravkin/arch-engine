//! The modules a path leads through.

use super::super::sites::{Imported, Target, use_name};
use super::super::targets::{Prefix, scope_chain};
use super::super::trees::format_use_path;
use super::{Name, Names};

const PLACES: [&str; 5] = ["crate", "self", "super", "::", "*"];

/// A path written in a block of a module.
#[derive(Clone, Copy)]
pub(in crate::graph::rust) struct Route<'n> {
    pub(super) names: &'n Names<'n>,
    pub(super) at: usize,
    pub(super) scope: &'n str,
    pub(super) segments: &'n [String],
}

/// A path that leads to no module, or to one that lacks its next name.
pub(in crate::graph::rust) struct DeadEnd {
    /// The last module on the way.
    pub after: Option<usize>,
    /// The name that is not found there, and what follows it.
    pub name: String,
    pub rest: Vec<String>,
    pub reason: Option<String>,
    /// The path starts at `crate`, `self`, `super`, a crate of the repository or a declared module.
    pub rooted: bool,
    /// The module of the path and those it names on the way, with all modules around each.
    pub around: Vec<usize>,
    /// The root module and the manifest of the crate that has the path.
    pub root: usize,
    pub manifest: Option<String>,
}

impl DeadEnd {
    /// The last module, where only the name of an item is missing in it.
    pub(in crate::graph::rust) fn known(&self) -> Option<usize> {
        self.after.filter(|_| self.rest.is_empty())
    }
}

impl Route<'_> {
    /// As written. A `self` at the end stands for every name of a module.
    pub(in crate::graph::rust) fn text(&self) -> String {
        match self.segments {
            [names @ .., last] if last == "self" && !names.is_empty() => format_use_path(names),
            names => format_use_path(names),
        }
    }

    /// The modules the path names, in order.
    pub(in crate::graph::rust) fn modules(&self) -> Vec<usize> {
        (1..=self.segments.len())
            .filter(|&length| !PLACES.contains(&self.segments[length - 1].as_str()))
            .map_while(|length| self.first(length).end())
            .collect()
    }

    /// The module the path ends at.
    pub(in crate::graph::rust) fn end(&self) -> Option<usize> {
        let names = self.names;
        match (names.context).prefix(&names.nodes, self.at, self.segments, self.scope) {
            Prefix::Module {
                current,
                remaining: [],
            } => Some(current),
            Prefix::Outcome(Target::Unresolved(_)) => {
                let (at, rest) = self.behind_glob()?;
                names.route(at, names.scope(at), &rest).end()
            }
            _ => None,
        }
    }

    /// The last module the path leads through, as a `use` of it would find it. `None` where that is
    /// outside of the repository, or where the path starts with an item that a `use` brings.
    pub(in crate::graph::rust) fn last_module(&self) -> Result<Option<usize>, Box<DeadEnd>> {
        let (names, context) = (self.names, self.names.context);
        // what a module that a `use` brings lacks is not named
        let from = |(at, path): (usize, Vec<String>)| {
            let found = names.route(at, names.scope(at), &path).last_module();
            found.unwrap_or_else(|end| end.after.or(Some(at)))
        };
        if let Some(start) = self.in_scope() {
            return Ok(from(start));
        }
        match context.prefix(&names.nodes, self.at, self.segments, self.scope) {
            Prefix::Imported { .. } | Prefix::Outcome(Target::External) => Ok(None),
            Prefix::Outcome(Target::Unresolved(reason)) => match self.behind_glob() {
                Some(start) => Ok(from(start)),
                None => self.dead_end(reason),
            },
            Prefix::Outcome(
                Target::Module(target)
                | Target::Item { target, .. }
                | Target::Unverified { target, .. },
            ) => Ok(Some(target)),
            Prefix::Module {
                current,
                remaining: [],
            } => {
                let holder = || self.first(self.segments.len() - 1).end();
                Ok(self.beside().and_then(|_| holder()).or(Some(current)))
            }
            Prefix::Module { current, remaining } => {
                // what follows the first name after the module belongs to a type
                match context.item_suffix(&names.nodes, current, &remaining[..1]) {
                    Target::Unresolved(reason)
                        if self.is_rooted() && !self.may_bring(current, &remaining[0]) =>
                    {
                        let missing = self.segments.len() - remaining.len();
                        Err(self.lost(Some(current), missing, reason, true))
                    }
                    _ => Ok(Some(current)),
                }
            }
        }
    }

    /// The module that the first name stands for in this place, and the path seen from it, where a
    /// `use` would take the name for another one: for a crate, or for a module outside of the block.
    fn in_scope(&self) -> Option<(usize, Vec<String>)> {
        let (names, node, head) = (self.names, self.names.nodes[self.at], &self.segments[0]);
        let own = node.child(head).is_some();
        let import = (self.in_block()).or_else(|| node.imported(head).filter(|_| !own));
        let first = &self.segments[..1];
        let taken = match (names.context).prefix(&names.nodes, self.at, first, self.scope) {
            Prefix::Module { current, .. } => Some(current),
            Prefix::Imported { .. } => return None,
            // a `*` may bring a module that has the name of a crate outside, such as `core`
            Prefix::Outcome(_) => None,
        };
        let start = match import.filter(|import| import.is_module) {
            Some(import) => import.target,
            None if own => return None,
            None => self.behind_glob()?.0,
        };
        (taken != Some(start)).then(|| self.seen_from(start))
    }

    /// What a `use` in the blocks around the path brings as its first name.
    fn in_block(&self) -> Option<&Imported> {
        let node = self.names.nodes[self.at];
        scope_chain(self.scope).find_map(|scope| node.scoped_imported(scope, &self.segments[0]))
    }

    /// Whether the path starts with a name that a `use` in the same file brings from `file`.
    pub(in crate::graph::rust) fn is_linked_to(&self, file: &str) -> bool {
        let (names, head) = (self.names, &self.segments[0]);
        let node = names.nodes[self.at];
        let around = || {
            let above = self.above(self.at);
            above.take_while(|&module| names.file(module) == node.file())
        };
        let outer = || around().find_map(|module| names.nodes[module].imported(head));
        match self.in_block().or_else(outer) {
            Some(import) => names.file(import.target) == file,
            None => (self.behind_glob())
                .is_some_and(|(start, _)| around().any(|at| self.has_glob(at, file, start))),
        }
    }

    /// Whether a `*` of module `at`, as far as the path sees it, takes from `file` the module
    /// `start` under the first name.
    fn has_glob(&self, at: usize, file: &str, start: usize) -> bool {
        let (names, head) = (self.names, &self.segments[0]);
        let scope = if at == self.at {
            self.scope
        } else {
            names.scope(at)
        };
        let brings = |from: usize| {
            let node = names.nodes[from];
            let imported = || node.imported(head).filter(|import| import.is_module);
            let named = (node.child(head)).or_else(|| imported().map(|import| import.target));
            named == Some(start)
                || (names.in_view(from, names.scope(from)).modules(head)).contains(&start)
        };
        let globs = names.nodes[at].uses().iter().filter(|raw| raw.is_wildcard);
        let mut seen = globs.filter(|raw| scope_chain(scope).any(|scope| scope == raw.scope));
        seen.any(|raw| {
            matches!(names.resolve(at, raw), Target::Module(from)
                if names.file(from) == file && brings(from))
        })
    }

    fn dead_end(&self, reason: Option<String>) -> Result<Option<usize>, Box<DeadEnd>> {
        let last = (1..self.segments.len())
            .rev()
            .find_map(|length| Some((self.first(length).end()?, length)));
        let after = last.map(|(module, _)| module);
        let missing = last.map_or_else(|| self.head(), |(_, length)| length);
        // a reason is given only for a module that is declared and could not be followed
        let rooted = reason.is_some() || self.is_rooted();
        if after.is_some_and(|after| !rooted || self.may_bring(after, &self.segments[missing])) {
            return Ok(after);
        }
        Err(self.lost(after, missing, reason, rooted))
    }

    fn lost(
        &self,
        after: Option<usize>,
        missing: usize,
        reason: Option<String>,
        rooted: bool,
    ) -> Box<DeadEnd> {
        let node = self.names.nodes[self.at];
        let way = std::iter::once(self.at).chain(self.modules());
        Box::new(DeadEnd {
            after,
            name: self.segments[missing].clone(),
            rest: self.segments[missing + 1..].to_vec(),
            reason,
            rooted,
            around: way.flat_map(|module| self.above(module)).collect(),
            root: node.root(),
            manifest: node.crate_manifest().map(str::to_string),
        })
    }

    /// A module and those around it, up to the root of its crate.
    fn above(&self, module: usize) -> impl Iterator<Item = usize> {
        std::iter::successors(Some(module), move |&module| {
            self.names.nodes[module].parent()
        })
    }

    /// The position of the first name.
    fn head(&self) -> usize {
        usize::from(self.segments.len() > 1 && self.segments[0] == "::")
    }

    fn is_rooted(&self) -> bool {
        matches!(self.segments[0].as_str(), "crate" | "self" | "super")
            || self.names.nodes[self.at].child(&self.segments[0]).is_some()
            || (self.first(self.head() + 1).end())
                .is_some_and(|module| self.names.nodes[module].parent().is_none())
    }

    /// Whether `module` may have `name` by a `use` in view of this place, or in another form of it
    /// under `cfg`. Code sees what the modules around it keep private; a `use` is not looked up so.
    fn may_bring(&self, module: usize, name: &str) -> bool {
        let inside = self.above(self.at).any(|around| around == module);
        let node = self.names.nodes[module];
        let brought = node.uses().iter().any(|raw| {
            raw.module_scope
                && (raw.public || inside)
                && (raw.is_wildcard || use_name(raw) == Some(name))
        });
        brought || node.doubtful().any(|other| other == name)
    }

    /// The module that only a glob brings as the first name, and the path seen from it.
    pub(super) fn behind_glob(&self) -> Option<(usize, Vec<String>)> {
        let head = self.segments.first()?;
        if PLACES.contains(&head.as_str()) {
            return None;
        }
        let brought = self.names.in_view(self.at, self.scope).modules(head);
        let mut brought = brought.into_iter();
        let (Some(start), None) = (brought.next(), brought.next()) else {
            return None;
        };
        Some(self.seen_from(start))
    }

    /// The path as it reads in `start`, the module that its first name stands for.
    fn seen_from(&self, start: usize) -> (usize, Vec<String>) {
        let mut path = self.segments.to_vec();
        path[0] = "self".to_string();
        (start, path)
    }

    /// The item that has the name of the module the path ends at. Outside of `use` such a path
    /// means the item: a module is neither a value nor a type.
    pub(super) fn beside(&self) -> Option<Name> {
        let last = self.segments.last()?;
        let parent = self.first(self.segments.len() - 1).end()?;
        let found = self.names.member(parent, last, &[]);
        (!matches!(found, Name::Unresolved(_))).then_some(found)
    }

    fn first(&self, length: usize) -> Self {
        Self {
            segments: &self.segments[..length],
            ..*self
        }
    }
}
