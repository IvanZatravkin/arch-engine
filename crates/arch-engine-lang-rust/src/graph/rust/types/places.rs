//! Every place where a name stands, read once: which export a path, type, pattern or macro uses,
//! and which functions a name may call where no call can be read.

mod written;

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::sync::Arc;

use tree_sitter::Node;

use crate::rust::cargo_facts::Cargo;
use arch_engine_types::graph::ProviderError;

use super::super::macros::{UnreadName, UnreadPath, names_in};
use super::super::syntax::{Src, field_text, named_children};
use super::super::uses::{Name, Names, path_segments};
use super::index::{Def, Index, Space, inner_scope};
use super::ty::ModuleId;
use super::{CallResolution, Open, Outcome, Source, lookup};
pub(in crate::graph::rust) use written::{Leads, WrittenPath};
use written::{Reader, Setting};

/// A file that uses a name of another one, or may by a macro. Any other doubt needs no record:
/// the file writes the name, and that alone makes a count of users a lower bound.
#[derive(Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(in crate::graph::rust) struct Use {
    pub file: String,
    /// The export's own name where it is settled, else the path as written.
    pub text: String,
    /// The file that declares it; where it is not settled, the module whose every name is meant.
    pub module: Option<String>,
    pub settled: bool,
    /// The name of a module.
    pub is_module: bool,
    /// In a `macro_rules!` body, which any file may expand.
    pub definition: bool,
}

pub(super) type Places = (BTreeSet<Use>, Vec<CallResolution>, Vec<WrittenPath>);

pub(super) fn read(
    index: &Index<'_>,
    names: &Names<'_>,
    sources: &BTreeMap<&str, Source<'_>>,
    cargo: &Cargo,
) -> Result<Places, ProviderError> {
    let reached: HashSet<&str> = names.files().map(|(_, file)| file).collect();
    let stray = sources.iter().filter(|(file, _)| !reached.contains(*file));
    let files = names
        .files()
        .filter_map(|(module, file)| Some((Some(module), sources.get(file)?)));
    let files: Vec<_> = files
        .chain(stray.map(|(_, source)| (None, source)))
        .collect();
    let setting = Setting::read(names, sources, cargo);
    let found = super::super::in_parallel(
        &files,
        || (),
        |_, &(module, source)| {
            let mut walk = Walk {
                index,
                names,
                src: source.src,
                uses: BTreeSet::new(),
                calls: Vec::new(),
                seen: HashSet::new(),
                bound: HashSet::new(),
                bare: Vec::new(),
                hidden: HashSet::new(),
                written: Reader::new(index, names, &setting, source.src),
            };
            match module {
                Some(module) => walk.file(module, source),
                None => walk.stray(source),
            }
            (walk.uses, walk.calls, walk.written.found)
        },
    )?;
    let mut all = Places::default();
    let mut readings = Vec::new();
    for ((_, source), (uses, calls, written)) in files.iter().zip(found) {
        all.0.extend(uses);
        all.1.extend(calls);
        readings.push((source.src.file, written));
    }
    all.2 = written::merged(readings);
    Ok(all)
}

struct Walk<'i, 't> {
    index: &'i Index<'t>,
    names: &'i Names<'i>,
    src: Src<'t>,
    uses: BTreeSet<Use>,
    calls: Vec<CallResolution>,
    /// Paths already looked up in their block; `true` for one in a pattern.
    seen: HashSet<(ModuleId, Arc<str>, Vec<String>, bool)>,
    /// Names this file gives to variables and type parameters.
    bound: HashSet<&'t str>,
    /// Settled names without a path, which a variable of the same name may hide.
    bare: Vec<Use>,
    /// Words a macro argument may mean otherwise than the module's own `mod` or `use`.
    hidden: HashSet<&'t str>,
    written: Reader<'i, 't>,
}

impl<'t> Walk<'_, 't> {
    fn file(&mut self, module: ModuleId, source: &Source<'t>) {
        for name in &source.unread.names {
            self.may_call(module, name);
        }
        // positions and bytes are those of the captured file, and read macros are calls in it
        let root = match source.readable {
            Some(readable) => {
                self.src.text = &readable.text;
                readable.tree.root_node()
            }
            None => source.tree.root_node(),
        };
        self.places(root, module);
        // after `places`, which finds the hidden words
        for path in &source.unread.paths {
            self.unread_path(module, path);
        }
        for found in std::mem::take(&mut self.bare) {
            if !self.bound.contains(found.text.as_str()) {
                self.uses.insert(found);
            }
        }
    }

    fn call(&mut self, found: &UnreadName, name: &str, outcome: Outcome) {
        let span = found.span;
        self.calls.push(CallResolution {
            file: self.src.file.to_string(),
            start: (span.line, span.column),
            end: (span.end_line, span.end_column),
            text: found.name.clone(),
            name: Some(name.to_string()),
            detail: None,
            outcome,
        });
    }

    /// A name in an unread macro may be a call of every function that has it. Names no function
    /// has say nothing about callers.
    fn may_call(&mut self, module: ModuleId, found: &UnreadName) {
        let (index, form) = (self.index, lookup::Form::Any);
        let candidates: Vec<_> = lookup::candidates(index, self.names, module, &found.name, form)
            .into_iter()
            .map(|id| index.functions[id].callee.clone())
            .collect();
        if !candidates.is_empty() {
            let reason = Open::UnreadMacro;
            self.call(found, &found.name, Outcome::Open { reason, candidates });
        }
    }

    /// Without a crate no path can be followed, so each name may call what has it, and what some
    /// `use` renamed to it.
    fn stray(&mut self, source: &Source<'t>) {
        for found in names_in(source.src, source.tree.root_node()) {
            for name in self.names.written_as(&found.name) {
                self.call(&found, name, Outcome::OutsideTree);
            }
        }
        // a bare name could be anything here
        for path in source.unread.paths.iter().filter(|p| p.segments.len() > 1) {
            self.add(path.segments.join("::"), None, path.definition);
        }
    }

    fn unread_path(&mut self, module: ModuleId, path: &UnreadPath) {
        let child = |at, name: &String| self.names.child(at, name).unwrap_or(at);
        let at = path.inside.iter().fold(module, child);
        let scope = self.names.scope(at);
        // who uses an export is asked of the module, a link of the block
        self.written
            .in_macro(at, &format!("{scope}{}", path.block), path);
        let known = match self.names.find(at, scope, &path.segments) {
            Name::External => return,
            // `places` skips token trees, so a bare name is recorded here or nowhere
            _ if path.segments.len() == 1 => {
                if path.definition || !self.module_or_import(at, scope, &path.segments[0]) {
                    return;
                }
                1
            }
            // what follows a type is no export
            Name::Item { rest, .. } => path.segments.len() - rest.len(),
            _ => path.segments.len(),
        };
        let opens = self.names.route(at, scope, &path.segments).end();
        let opens = opens.map(|module| self.names.file(module).to_string());
        self.add(path.segments[..known].join("::"), opens, path.definition);
    }

    /// Macro arguments are full of names; only these are sure to mean something to the file.
    fn module_or_import(&self, at: ModuleId, scope: &str, name: &str) -> bool {
        if self.hidden.contains(name) {
            return false;
        }
        let file = self.src.file;
        let module = self.names.child(at, name);
        module.is_some_and(|module| self.names.file(module) != file)
            || !self
                .names
                .in_view(at, scope)
                .brought(name, false)
                .is_empty()
    }

    fn add(&mut self, text: String, module: Option<String>, definition: bool) {
        self.uses.insert(Use {
            file: self.src.file.to_string(),
            text,
            module,
            settled: false,
            is_module: false,
            definition,
        });
    }

    /// A path uses every module it leads through.
    fn through(&mut self, module: ModuleId, scope: &str, segments: &[String]) {
        for found in self.names.route(module, scope, segments).modules() {
            let declared = self.names.declared(found);
            if let Some((file, name)) = declared.filter(|(file, _)| *file != self.src.file) {
                self.uses.insert(Use {
                    file: self.src.file.to_string(),
                    text: name.to_string(),
                    module: Some(file.to_string()),
                    settled: true,
                    is_module: true,
                    definition: false,
                });
            }
        }
    }

    fn imports(&mut self, module: ModuleId) {
        let names = self.names;
        for (scope, segments) in names.imports(module) {
            self.through(module, scope, segments);
        }
    }

    fn places(&mut self, root: Node<'t>, module: ModuleId) {
        self.imports(module);
        let mut open = vec![(root, module, Arc::<str>::from(self.names.scope(module)))];
        while let Some((node, module, scope)) = open.pop() {
            let inner = |scope, module| {
                let children = named_children(node).into_iter().rev();
                children.map(move |child| (child, module, Arc::clone(&scope)))
            };
            match node.kind() {
                "attribute_item"
                | "inner_attribute_item"
                | "use_declaration"
                | "lifetime"
                | "label"
                | "line_comment"
                | "block_comment"
                | "token_tree"
                | "macro_definition" => {}
                "shorthand_field_identifier" => {
                    self.bound.insert(self.src.text(node));
                }
                "identifier" | "type_identifier" if declares(node) => {
                    self.hidden.insert(self.src.text(node));
                    if node
                        .parent()
                        .is_some_and(|of| of.kind().ends_with("_parameter"))
                    {
                        self.bound.insert(self.src.text(node));
                    }
                }
                "identifier" | "type_identifier" => self.path(node, module, &scope),
                "scoped_identifier" | "scoped_type_identifier" => {
                    self.path(node, module, &scope);
                    // the types in `Vec::<Lamp>::new` and `<Lamp as Lit>::on`
                    let mut parts = vec![node];
                    while let Some(part) = parts.pop() {
                        match part.kind() {
                            "type_arguments" | "bracketed_type" => {
                                open.push((part, module, Arc::clone(&scope)));
                            }
                            _ => parts.extend(named_children(part)),
                        }
                    }
                }
                "mod_item" => {
                    let Some(body) = node.child_by_field_name("body") else {
                        continue;
                    };
                    let child = field_text(self.src, node, "name")
                        .filter(|_| *scope == *self.names.scope(module))
                        .and_then(|name| self.names.child(module, name));
                    child.into_iter().for_each(|child| self.imports(child));
                    open.push(match child {
                        Some(child) => (body, child, self.names.scope(child).into()),
                        None => (body, module, inner_scope(&scope, body)),
                    });
                }
                "block" => open.extend(inner(inner_scope(&scope, node), module)),
                "macro_invocation" => {
                    let name = node.child_by_field_name("macro");
                    let name = name.map(|name| self.src.text(name));
                    let own = name.and_then(|name| self.index.words.get(name.rsplit("::").next()?));
                    for word in own.into_iter().flatten() {
                        self.in_macro(word.to_string(), module, &scope);
                    }
                    // in a block it may mean a variable, a parameter or a `use` of the block
                    if *scope != *self.names.scope(module) {
                        self.hide_words(node);
                    }
                    open.extend(inner(scope, module));
                }
                _ => open.extend(inner(scope, module)),
            }
        }
    }

    fn hide_words(&mut self, call: Node<'t>) {
        let mut open = vec![call];
        while let Some(node) = open.pop() {
            if node.kind() == "identifier" {
                self.hidden.insert(self.src.text(node));
            }
            open.extend(named_children(node));
        }
    }

    /// A name that a macro of the repository writes uses what it means where the macro is called.
    fn in_macro(&mut self, name: String, module: ModuleId, scope: &str) {
        let path = [name];
        let elsewhere = match self.names.find(module, scope, &path) {
            Name::Item { module, .. } => self.names.file(module) != self.src.file,
            Name::Several { .. } => true,
            Name::Unresolved(_) => self.names.in_view(module, scope).might_hide(&path[0]),
            Name::External | Name::Module(_) => false,
        };
        if elsewhere {
            let [name] = path;
            self.add(name, None, false);
        }
    }

    fn path(&mut self, node: Node<'t>, module: ModuleId, scope: &Arc<str>) {
        let segments = path_segments(self.src, node);
        let Some(head) = segments.first().filter(|head| *head != "Self") else {
            return;
        };
        let (pattern, single) = (in_pattern(node), segments.len() == 1);
        let key = (module, Arc::clone(scope), segments.clone(), pattern);
        if !self.seen.insert(key) {
            return;
        }
        let rooted = matches!(head.as_str(), "crate" | "self" | "super" | "::");
        let here = |space| !self.index.declared(module, scope, head, space).is_empty();
        // a longer path starts with a type or a module, never with a value
        if !rooted && (here(Space::Type) || (single && here(Space::Value))) {
            return;
        }
        if !single && !self.written.path(node, module, scope, &segments) {
            let again = (module, Arc::clone(scope), segments.clone(), pattern);
            self.seen.remove(&again);
        }
        self.through(module, scope, &segments[..segments.len() - 1]);
        match self.names.find(module, scope, &segments) {
            Name::External | Name::Module(_) | Name::Several { .. } => {}
            Name::Item { module, name, .. } => {
                // a pattern uses constants and unit structs; any other name in it is a variable
                if pattern && single && !self.is_constant(module, &name) {
                    self.bound.insert(self.src.text(node));
                } else if self.names.file(module) != self.src.file {
                    let found = Use {
                        file: self.src.file.to_string(),
                        text: name,
                        module: Some(self.names.file(module).to_string()),
                        settled: true,
                        is_module: false,
                        definition: false,
                    };
                    if single {
                        self.bare.push(found);
                    } else {
                        self.uses.insert(found);
                    }
                }
            }
            // a name that nothing here brings is a variable, or comes with the language
            Name::Unresolved(_) => {
                let brought = self.names.child(module, head).is_some()
                    || self.names.in_view(module, scope).might_hide(head);
                if pattern && single && !brought {
                    self.bound.insert(self.src.text(node));
                }
            }
        }
    }

    fn is_constant(&self, module: ModuleId, name: &str) -> bool {
        let scope = self.names.scope(module);
        let found = self.index.declared(module, scope, name, Space::Value);
        let constant = |def: &Def| matches!(def, Def::Constant(_) | Def::Type(_));
        found.iter().any(constant)
    }
}

/// The name an item, a parameter or a bound type gets, not one it uses.
fn declares(node: Node<'_>) -> bool {
    node.parent().is_some_and(|parent| {
        parent.kind() != "struct_expression" && parent.child_by_field_name("name") == Some(node)
    })
}

fn in_pattern(node: Node<'_>) -> bool {
    node.parent().is_some_and(|parent| {
        let is = |field| parent.child_by_field_name(field) == Some(node);
        is("pattern")
            || parent.kind() == "closure_parameters"
            || (parent.kind().ends_with("_pattern") && !is("type") && !is("condition"))
    })
}
