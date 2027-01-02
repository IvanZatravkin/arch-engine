//! What the `use` items in view of a place may bring under a name.

use std::collections::HashSet;

use super::super::sites::{RawUse, Target, use_name};
use super::super::targets::scope_chain;
use super::Names;

/// The `use` items that count at one place: in a block of a module.
pub(in crate::graph::rust) struct InView<'n> {
    pub(super) names: &'n Names<'n>,
    pub(super) module: usize,
    pub(super) scope: &'n str,
}

impl<'n> InView<'n> {
    /// The last name of a path that leads outside, as its owner spells it: an alias of an import
    /// is replaced by the imported name.
    pub(in crate::graph::rust) fn outside_name(&self, segments: &[String]) -> String {
        let imported = match segments {
            [name] => self.visible_uses().find_map(|raw| {
                (!raw.is_wildcard && use_name(raw) == Some(name.as_str()))
                    .then(|| raw.segments.iter().rev().find(|last| *last != "self"))
                    .flatten()
            }),
            _ => None,
        };
        imported.or(segments.last()).cloned().unwrap_or_default()
    }

    /// Whether a `use` or a glob may bring a declaration of `name` that the lookup does not
    /// follow, so that an unfound name is not certain to come from outside.
    pub(in crate::graph::rust) fn might_hide(&self, name: &str) -> bool {
        if self.names.doubtful.contains(name) {
            return true;
        }
        let imported_here = self.visible_uses().any(|raw| {
            !raw.is_wildcard
                && use_name(raw) == Some(name)
                && !matches!(self.names.resolve(self.module, raw), Target::External)
        });
        if imported_here {
            return true;
        }
        let mut open = Vec::new();
        let mut seen = HashSet::new();
        let mut globs: Vec<(usize, &RawUse)> = self
            .visible_uses()
            .filter(|raw| raw.is_wildcard)
            .map(|raw| (self.module, raw))
            .collect();
        loop {
            for (at, raw) in globs.drain(..) {
                match self.names.resolve(at, raw) {
                    Target::Module(target) => open.push(target),
                    Target::Unverified { .. } | Target::Unresolved(_) => return true,
                    Target::External | Target::Item { .. } => {}
                }
            }
            let Some(at) = open.pop() else {
                return false;
            };
            if !seen.insert(at) {
                continue;
            }
            let node = self.names.nodes[at];
            if node.has_local_decl(name) || node.imported(name).is_some() {
                return true;
            }
            globs.extend(
                node.uses()
                    .iter()
                    .filter(|raw| raw.is_wildcard && raw.module_scope)
                    .map(|raw| (at, &**raw)),
            );
        }
    }

    /// The full paths `name` may stand for by the `use` items of this very block: those that
    /// name it, and with `globs` those that bring everything.
    pub(in crate::graph::rust) fn brought(&self, name: &str, globs: bool) -> Vec<Vec<String>> {
        let path = |raw: &RawUse| {
            let mut path = raw.segments.clone();
            if path
                .last()
                .is_some_and(|last| last == "self" || last == "*")
            {
                path.pop();
            }
            path.extend(globs.then(|| name.to_string()));
            path
        };
        self.names.nodes[self.module]
            .uses()
            .iter()
            .filter(|raw| raw.scope == self.scope && raw.is_wildcard == globs)
            .filter(|raw| globs || use_name(raw) == Some(name))
            .map(|raw| path(raw))
            .collect()
    }

    /// The modules that the globs in view bring as `name`. A module sees what its parents keep
    /// private.
    pub(in crate::graph::rust) fn modules(&self, name: &str) -> HashSet<usize> {
        let (mut found, mut seen) = (HashSet::new(), HashSet::new());
        let (names, at) = (self.names, self.module);
        let mut open: Vec<_> = self.visible_uses().map(|raw| (at, raw)).collect();
        while let Some((from, raw)) = open.pop() {
            if !raw.is_wildcard {
                continue;
            }
            let Target::Module(target) = names.resolve(from, raw) else {
                continue;
            };
            if !seen.insert(target) {
                continue;
            }
            let node = names.nodes[target];
            let mut above = std::iter::successors(Some(at), |&module| names.nodes[module].parent());
            let inside = above.any(|module| module == target);
            let private = || {
                let imported = node.imported(name).filter(|import| import.is_module);
                imported.filter(|_| inside).map(|import| import.target)
            };
            let own = node.child(name).or_else(|| node.reexported_module(name));
            found.extend(own.or_else(private));
            let next = node.uses().iter().map(|raw| &**raw);
            let next = next.filter(|raw| raw.module_scope && (raw.public || inside));
            open.extend(next.map(|raw| (target, raw)));
        }
        found
    }

    fn visible_uses(&self) -> impl Iterator<Item = &'n RawUse> {
        let scope = self.scope;
        self.names.nodes[self.module]
            .uses()
            .iter()
            .map(|raw| &**raw)
            .filter(move |raw| scope_chain(scope).any(|scope| scope == raw.scope))
    }
}
