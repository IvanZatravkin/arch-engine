//! The files that paths written in full lead to without a `use`, and the paths that lead nowhere.

use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};

use tree_sitter::Node;

use crate::rust::cargo_facts::Cargo;
use crate::rust::syntax::{attr_path, is_file_macro};

use super::super::super::macros::UnreadPath;
use super::super::super::syntax::{Src, field_text, is_comment, named_children};
use super::super::super::uses::{DeadEnd, Names};
use super::super::Source;
use super::super::index::{Index, Space};
use super::super::ty::ModuleId;

type Position = (u32, u32);

pub(in crate::graph::rust) struct WrittenPath {
    pub file: String,
    /// As written, without generic arguments.
    pub text: String,
    /// Its first place in the file.
    pub at: Position,
    pub leads: Leads,
}

pub(in crate::graph::rust) enum Leads {
    To {
        file: String,
        /// Only a macro that could not be read has the path.
        in_macro: bool,
    },
    Nowhere {
        reason: Option<String>,
    },
}

/// What the files and manifests say about modules and crates beside their names.
pub(super) struct Setting<'s> {
    /// Modules declared behind `#[cfg]`.
    gated: HashSet<ModuleId>,
    /// The same by parent and name, where the module itself is not there.
    absent: HashSet<(ModuleId, &'s str)>,
    /// Modules that take in another file by `include!`: what they declare is not known.
    open: HashSet<ModuleId>,
    /// `real` of each `extern crate real as shown`, by module and `shown`.
    renamed: HashMap<(ModuleId, &'s str), &'s str>,
    /// Crates of the repository, by the manifest that names them and the name there.
    crates: HashSet<(&'s str, &'s str)>,
}

impl<'s> Setting<'s> {
    pub(super) fn read(
        names: &Names<'_>,
        sources: &BTreeMap<&str, Source<'s>>,
        cargo: &'s Cargo,
    ) -> Self {
        let dependencies = cargo.dependencies.iter();
        let mut setting = Self {
            gated: HashSet::new(),
            absent: HashSet::new(),
            open: HashSet::new(),
            renamed: HashMap::new(),
            crates: dependencies
                .filter(|found| !found.to_manifest.is_empty())
                .map(|found| (found.from_manifest.as_str(), found.alias.as_str()))
                .collect(),
        };
        for (module, file) in names.files() {
            if let Some(source) = sources.get(file) {
                setting.items(names, source.src, source.tree.root_node(), module);
            }
        }
        setting
    }

    fn items(&mut self, names: &Names<'_>, src: Src<'s>, parent: Node<'_>, module: ModuleId) {
        let mut attributes = false;
        for node in named_children(parent) {
            if node.kind() == "attribute_item" {
                attributes |= is_cfg(src, node);
            }
            if node.kind() == "attribute_item" || is_comment(node) {
                continue;
            }
            let behind = std::mem::take(&mut attributes);
            let name = field_text(src, node, "name");
            match (node.kind(), name) {
                ("inner_attribute_item", _) if is_cfg(src, node) => {
                    self.gated.insert(module);
                }
                ("extern_crate_declaration", Some(real)) => {
                    let shown = field_text(src, node, "alias").unwrap_or(real);
                    self.renamed.insert((module, shown), real);
                }
                ("mod_item", Some(name)) => {
                    let child = names.child(module, name);
                    if behind {
                        match child {
                            Some(child) => self.gated.insert(child),
                            None => self.absent.insert((module, name)),
                        };
                    }
                    if let (Some(child), Some(body)) = (child, node.child_by_field_name("body")) {
                        self.items(names, src, body, child);
                    }
                }
                ("macro_invocation" | "expression_statement", _) => {
                    let call = named_children(node).into_iter().next();
                    let called = [Some(node), call].into_iter().flatten();
                    let mut names = called.filter_map(|of| field_text(src, of, "macro"));
                    if names.any(is_file_macro) {
                        self.open.insert(module);
                    }
                }
                _ => {}
            }
        }
    }
}

/// What one reading of a file found.
#[derive(Default)]
pub(super) struct Found {
    /// By path and target: whether only a macro has it, and its first place.
    links: BTreeMap<(String, String), (bool, Position)>,
    dead: BTreeMap<String, (Position, Option<String>)>,
    /// `dead` has a path whose module only the caller of a macro decides. One stands for all.
    of_caller: bool,
}

pub(super) struct Reader<'i, 't> {
    index: &'i Index<'t>,
    names: &'i Names<'i>,
    setting: &'i Setting<'i>,
    /// The captured text, not the one with readable macros written as calls.
    src: Src<'t>,
    pub(super) found: Found,
}

impl<'i, 't> Reader<'i, 't> {
    pub(super) fn new(
        index: &'i Index<'t>,
        names: &'i Names<'i>,
        setting: &'i Setting<'i>,
        src: Src<'t>,
    ) -> Self {
        Self {
            index,
            names,
            setting,
            src,
            found: Found::default(),
        }
    }

    /// `false` where only `#[cfg]` keeps the path from being reported, which may stand elsewhere
    /// without it.
    pub(super) fn path(
        &mut self,
        node: Node<'_>,
        module: ModuleId,
        scope: &str,
        segments: &[String],
    ) -> bool {
        // `pub(in crate::part)` uses nothing
        let restricts = |of: Node<'_>| of.kind() == "visibility_modifier";
        if node.parent().is_some_and(restricts) {
            return true;
        }
        // a module inside a function has no place in the module tree
        let in_block = scope != self.names.scope(module);
        if in_block && segments[0] != "crate" && in_module_of_block(node) {
            return true;
        }
        let mut segments = Cow::Borrowed(segments);
        // a readable macro is written as a call, with `_` for its `!`
        if self.src.written(node).ends_with('!')
            && let Some(last) = segments.to_mut().last_mut()
        {
            last.pop();
        }
        let at = self.src.position(node);
        match self.follow(module, scope, &segments) {
            Ok(Some(target)) => self.link((module, scope, &segments), target, (false, at)),
            Ok(None) | Err(None) => {}
            Err(Some(end)) => {
                if self.is_gated(module, &end) || is_behind_cfg(self.src, node) {
                    if let Some(known) = end.known() {
                        self.link((module, scope, &segments), known, (false, at));
                    }
                    return false;
                }
                let text = self.names.route(module, scope, &segments).text();
                let (first, _) = (self.found.dead.entry(text)).or_insert((at, end.reason));
                *first = at.min(*first);
            }
        }
        true
    }

    /// In a macro that could not be read the words may mean something else, so a path that leads
    /// nowhere gives at most the link to its module. One that is complete only where the macro is
    /// called says nothing.
    pub(super) fn in_macro(&mut self, module: ModuleId, scope: &str, path: &UnreadPath) {
        let segments = &path.segments;
        if segments.len() == 1 || path.open {
            return;
        }
        if path.definition && matches!(segments[0].as_str(), "self" | "super") {
            if !std::mem::replace(&mut self.found.of_caller, true) {
                let text = self.names.route(module, scope, segments).text();
                let reason = "`self` and `super` in a macro depend on where it is called";
                let dead = (path.start, Some(reason.to_string()));
                self.found.dead.entry(text).or_insert(dead);
            }
            return;
        }
        let found = self.follow(module, scope, segments);
        let known = found.unwrap_or_else(|end| end?.known());
        if let Some(target) = known {
            self.link((module, scope, segments), target, (true, path.start));
        }
    }

    fn link(
        &mut self,
        (module, scope, segments): (ModuleId, &str, &[String]),
        target: ModuleId,
        place: (bool, Position),
    ) {
        let file = self.names.file(target);
        let route = self.names.route(module, scope, segments);
        if file == self.src.file || route.is_linked_to(file) {
            return;
        }
        let key = (route.text(), file.to_string());
        let first = self.found.links.entry(key).or_insert(place);
        *first = place.min(*first);
    }

    /// The last module of the path. `Err(None)` where the start of the path is not known either.
    fn follow(
        &self,
        module: ModuleId,
        scope: &str,
        segments: &[String],
    ) -> Result<Option<ModuleId>, Option<Box<DeadEnd>>> {
        let (names, setting) = (self.names, self.setting);
        // `self::super::part` is `super::part`
        let plain = match segments {
            [first, rest @ ..]
                if first == "self" && rest.first().is_some_and(|it| it == "super") =>
            {
                rest
            }
            _ => segments,
        };
        let mut found = names.route(module, scope, plain).last_module();
        if let Err(end) = &found {
            let holder = end.after.unwrap_or(end.root);
            if let Some(&real) = setting.renamed.get(&(holder, end.name.as_str())) {
                let start: &[&str] = if real == "self" {
                    &["crate"]
                } else {
                    &["::", real]
                };
                let start = start.iter().map(|name| (*name).to_string());
                let path: Vec<String> = start.chain(end.rest.iter().cloned()).collect();
                let further = names.route(module, scope, &path).last_module();
                found = further.map_err(|mut next| {
                    next.around.extend(&end.around);
                    next
                });
            }
        }
        let end = match found {
            Ok(module) => return Ok(module),
            Err(end) => end,
        };
        let holder = end.after.unwrap_or(module);
        let name = end.name.as_str();
        // `use` does not know the functions and statics of an `extern` block
        let declared = |space| {
            let found = (self.index).declared_in(holder, names.scope(holder), name, space);
            !found.is_empty()
        };
        let spaces = [Space::Type, Space::Value, Space::Macro];
        if setting.open.contains(&holder) || spaces.into_iter().any(declared) {
            return Ok(Some(holder));
        }
        // a crate of the repository whose root was not captured
        let is_crate = end.after.is_none()
            && (end.manifest.as_deref()).is_some_and(|by| setting.crates.contains(&(by, name)));
        Err((end.rooted || is_crate).then_some(end))
    }

    /// The path stands in a module behind `#[cfg]`, or leads through one.
    fn is_gated(&self, module: ModuleId, end: &DeadEnd) -> bool {
        let Setting { gated, absent, .. } = self.setting;
        end.around.iter().any(|module| gated.contains(module))
            || absent.contains(&(end.after.unwrap_or(module), end.name.as_str()))
    }
}

/// A file that several crate roots reach is read once for each. Its links are those of every
/// reading; a path leads nowhere only if it does so in all.
pub(super) fn merged(readings: Vec<(&str, Found)>) -> Vec<WrittenPath> {
    let mut times: HashMap<&str, usize> = HashMap::new();
    let mut links: BTreeMap<(&str, String, String), (bool, Position)> = BTreeMap::new();
    let mut dead: BTreeMap<(&str, String), (usize, Position, Option<String>)> = BTreeMap::new();
    for (file, found) in readings {
        *times.entry(file).or_default() += 1;
        for ((text, target), place) in found.links {
            let first = links.entry((file, text, target)).or_insert(place);
            *first = place.min(*first);
        }
        for (text, (at, reason)) in found.dead {
            let (count, first, _) = dead.entry((file, text)).or_insert((0, at, reason));
            *count += 1;
            *first = at.min(*first);
        }
    }
    let links = links
        .into_iter()
        .map(|((file, text, target), (in_macro, at))| WrittenPath {
            file: file.to_string(),
            text,
            at,
            leads: Leads::To {
                file: target,
                in_macro,
            },
        });
    let dead = dead
        .into_iter()
        .filter(|((file, _), (count, ..))| times[file] == *count)
        .map(|((file, text), (_, at, reason))| WrittenPath {
            file: file.to_string(),
            text,
            at,
            leads: Leads::Nowhere { reason },
        });
    links.chain(dead).collect()
}

fn is_cfg(src: Src<'_>, attribute: Node<'_>) -> bool {
    attr_path(src.text(attribute)) == "cfg"
}

/// Whether a module written inside a function is the innermost one around the node.
fn in_module_of_block(node: Node<'_>) -> bool {
    let mut around = std::iter::successors(node.parent(), |node| node.parent());
    around.any(|node| node.kind() == "mod_item") && around.any(|node| node.kind() == "block")
}

/// Whether the node, or anything around it in the file, has the attribute `#[cfg]`.
fn is_behind_cfg(src: Src<'_>, node: Node<'_>) -> bool {
    std::iter::successors(Some(node), |node| node.parent()).any(|node| {
        let Some(parent) = node.parent() else {
            return false;
        };
        // these have their attributes inside, before the first part
        let inside = matches!(parent.kind(), "match_arm" | "field_initializer");
        let mut behind = false;
        for sibling in named_children(parent) {
            match sibling.kind() {
                "inner_attribute_item" if is_cfg(src, sibling) => return true,
                "attribute_item" => behind |= is_cfg(src, sibling),
                _ if sibling == node => return behind,
                _ => behind &= inside || is_comment(sibling),
            }
        }
        false
    })
}
