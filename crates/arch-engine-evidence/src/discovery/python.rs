//! The files that use a public Python function or class, and the places that may use it unseen.
//!
//! A file counts if it calls the definition or imports it by name. Where the language leaves that
//! open, the place is named in a limit and the count is only a lower bound.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use arch_engine_types::graph::ProviderOutput;
use arch_engine_types::languages::{TreeSitterLanguage, language_by_id};
use arch_engine_types::{EngineEntity, EngineRelation, EngineSnapshot};
use serde_json::{Map, Value, json};

use super::provider_limits::report_uncounted;
use super::rust_gaps::format_sample;
use super::{EXPORT_INDEX, REL_CALLS, REL_IMPORTS, attr_str, gap};

pub(super) fn is_python_provider(provider: &str) -> bool {
    language_by_id(provider)
        .is_some_and(|entry| entry.tree_sitter == Some(TreeSitterLanguage::Python))
}

/// Users of one definition outside its own file.
#[derive(Default)]
struct Users<'a> {
    files: BTreeSet<&'a str>,
    calls: BTreeMap<&'a str, BTreeSet<u32>>,
    /// Packages that only pass the name on in their `__init__.py`.
    packages: BTreeSet<&'a str>,
    open: bool,
}

#[derive(Default)]
pub(super) struct PythonUsers<'a> {
    unread: bool,
    /// By definition id. A definition that is missing here was not counted.
    users: HashMap<&'a str, Users<'a>>,
}

impl<'a> PythonUsers<'a> {
    pub(super) fn build(
        code: &'a [ProviderOutput],
        exported: &[&'a EngineEntity],
        head: &'a EngineSnapshot,
        output: &mut ProviderOutput,
    ) -> Self {
        let mut index = Self::default();
        let providers: Vec<&ProviderOutput> = code
            .iter()
            .filter(|p| is_python_provider(&p.provider) && p.collected.contains("declaration"))
            .collect();
        if providers.is_empty() {
            return index;
        }
        let python = exported
            .iter()
            .copied()
            .filter(|e| is_python_provider(&e.provider));
        let (callable, variables): (Vec<&'a EngineEntity>, Vec<_>) =
            python.partition(|e| matches!(e.subkind.as_deref(), Some("function" | "class")));
        report_uncounted(&variables, "a Python module variable", output);
        let complete = providers
            .iter()
            .all(|p| p.collected.contains(REL_IMPORTS) && p.collected.contains("relation:calls"));
        if !complete {
            let detail = "Python imports or calls incomplete; usingFiles omitted.";
            gap(output, &[EXPORT_INDEX], None, None, detail.into());
            return index;
        }
        let reading = Reading::of(&providers, head, &callable);
        index.unread = report_unread(&providers, head, &reading.broken, output);
        for decl in callable {
            let users = reading.users_of(decl, output);
            index.users.insert(decl.id.as_str(), users);
        }
        index
    }

    pub(super) fn describe(&self, decl: &EngineEntity, attrs: &mut Map<String, Value>) {
        let users = self.users.get(decl.id.as_str());
        if let Some(users) = users {
            attrs.insert("usingFiles".into(), json!(users.files.len()));
            attrs.insert("userFiles".into(), json!(users.files));
            attrs.insert("callLines".into(), json!(users.calls));
            if !users.packages.is_empty() {
                attrs.insert("reexportedIn".into(), json!(users.packages));
            }
        }
        let complete = users.is_some_and(|users| !users.open && !self.unread);
        attrs.insert("usingFilesComplete".into(), json!(complete));
    }
}

/// An import that may bind a name.
struct Open<'a> {
    file: &'a str,
    line: u32,
    reason: &'a str,
    /// The module's file, if the import leads to one.
    module: Option<&'a str>,
}

/// What the Python files say about the names they use.
#[derive(Default)]
struct Reading<'a> {
    /// By definition id: the lines that call it, by file.
    calls: HashMap<&'a str, BTreeMap<&'a str, BTreeSet<u32>>>,
    /// By definition id: the files that import it by name.
    importers: HashMap<&'a str, BTreeSet<&'a str>>,
    /// Definition ids with the packages whose `__init__.py` uses what it imports, or may use it.
    used: HashSet<(&'a str, &'a str)>,
    maybe: HashSet<(&'a str, &'a str)>,
    /// By importing file: the files of modules that it imports as a whole.
    whole: HashMap<&'a str, HashSet<&'a str>>,
    /// By a module's file: the files with `from module import *`.
    stars: HashMap<&'a str, Vec<&'a str>>,
    /// By the last part of the imported name.
    open: HashMap<&'a str, Vec<Open<'a>>>,
    /// By definition id, or by name where an import leaves the definition open: the other names
    /// that imports give it, and the files of these imports.
    aliases: HashMap<&'a str, Vec<(&'a str, &'a str)>>,
    /// Files and the names they define at the top level.
    defined: HashSet<(&'a str, &'a str)>,
    /// By name: the files that write it, with what stands before its dot.
    written: HashMap<&'a str, BTreeMap<&'a str, HashSet<&'a str>>>,
    /// Files that import modules by a computed name.
    dynamic: HashSet<&'a str>,
    /// Files with a syntax error.
    broken: BTreeSet<&'a str>,
}

impl<'a> Reading<'a> {
    fn of(
        providers: &[&'a ProviderOutput],
        head: &'a EngineSnapshot,
        callable: &[&'a EngineEntity],
    ) -> Self {
        let mut reading = Self::default();
        let mut modules = HashMap::new();
        for entity in providers.iter().flat_map(|p| &p.entities) {
            let file = entity.location.file.as_str();
            match (entity.kind.as_str(), entity.qualified_name.as_deref()) {
                ("module", _) => {
                    modules.insert(entity.id.as_str(), file);
                }
                ("declaration", Some(name)) => {
                    reading.defined.insert((file, name));
                }
                _ => {}
            }
        }
        for relation in providers.iter().flat_map(|p| p.relations.iter()) {
            if relation.external == Some(true) {
                continue;
            }
            if relation.kind == REL_IMPORTS {
                reading.import(relation, &modules);
            } else if relation.kind == REL_CALLS
                && relation.resolved
                && let Some(target) = relation.to.as_deref()
            {
                let calls = reading.calls.entry(target).or_default();
                let lines = calls.entry(relation.location.file.as_str()).or_default();
                lines.insert(relation.location.line);
            }
        }
        let limits = providers.iter().flat_map(|p| &p.limits);
        let broken = limits.filter(|limit| limit.kind == "parse-error");
        let broken = broken.filter_map(|limit| Some(limit.location.as_ref()?.file.as_str()));
        reading.broken.extend(broken);
        let mut names: HashSet<&str> = callable.iter().filter_map(|e| e.name.as_deref()).collect();
        names.extend(reading.aliases.values().flatten().map(|(alias, _)| alias));
        for file in providers.iter().flat_map(|p| &p.universe) {
            if let Some(text) = head.files.get(file) {
                reading.words(file, text, &names);
            }
        }
        reading
    }

    fn import(&mut self, relation: &'a EngineRelation, modules: &HashMap<&'a str, &'a str>) {
        let Some(attrs) = relation.attrs.as_ref() else {
            return;
        };
        let (file, line) = (relation.location.file.as_str(), relation.location.line);
        let module = relation.to.as_deref().and_then(|id| modules.get(id));
        let module = module.copied();
        let definitions = attrs.get("definitions").and_then(Value::as_object);
        let aliases = attrs.get("aliases").and_then(Value::as_object);
        for (alias, name) in aliases.into_iter().flatten() {
            let id = name.as_str().and_then(|name| definitions?.get(name));
            if let Some(key) = id.unwrap_or(name).as_str() {
                self.aliases.entry(key).or_default().push((alias, file));
            }
        }
        if !relation.resolved {
            let reason = attr_str(&relation.attrs, "reason").unwrap_or("unresolved");
            for name in texts(attrs, "names") {
                let last = name.rsplit('.').next().unwrap_or(name);
                self.open.entry(last).or_default().push(Open {
                    file,
                    line,
                    reason: reason.strip_suffix("-import").unwrap_or(reason),
                    module,
                });
            }
            return;
        }
        let mut by_name = definitions.is_some();
        for (name, id) in definitions.into_iter().flatten() {
            let Some(id) = id.as_str() else {
                continue;
            };
            self.importers.entry(id).or_default().insert(file);
            if texts(attrs, "used").any(|used| used == name) {
                self.used.insert((id, file));
            } else if texts(attrs, "maybeUsed").any(|used| used == name) {
                self.maybe.insert((id, file));
            }
        }
        for name in texts(attrs, "open") {
            by_name |= name != "*";
            if name != "*" {
                self.open.entry(name).or_default().push(Open {
                    file,
                    line,
                    reason: "conditional",
                    module,
                });
            } else if let Some(module) = module {
                self.stars.entry(module).or_default().push(file);
            }
        }
        if let Some(module) = module.filter(|_| !by_name) {
            self.whole.entry(file).or_default().insert(module);
        }
    }

    fn words(&mut self, file: &'a str, text: &'a str, names: &HashSet<&'a str>) {
        let part = |c: char| c == '_' || c == '.' || c.is_alphanumeric();
        for dotted in text.split(|c| !part(c)) {
            let mut before = "";
            for word in dotted.split('.') {
                if let Some(&name) = names.get(word) {
                    let files = self.written.entry(name).or_default();
                    files.entry(file).or_default().insert(before);
                } else if matches!(word, "import_module" | "__import__") {
                    self.dynamic.insert(file);
                }
                before = word;
            }
        }
    }

    fn users_of(&self, decl: &'a EngineEntity, output: &mut ProviderOutput) -> Users<'a> {
        let (id, owner) = (decl.id.as_str(), decl.location.file.as_str());
        let name = decl.name.as_deref().unwrap_or_default();
        let mut calls = self.calls.get(id).cloned().unwrap_or_default();
        calls.remove(owner);
        let importers = self.importers.get(id).into_iter().flatten().copied();
        let (packages, mut files): (BTreeSet<&str>, BTreeSet<&str>) =
            importers.filter(|file| *file != owner).partition(|file| {
                let used = calls.contains_key(file) || self.used.contains(&(id, *file));
                is_package(file) && !used
            });
        files.extend(calls.keys());
        let mut users = Users {
            files,
            calls,
            packages,
            open: false,
        };
        let places = self.open_places(name, owner, id, &users);
        if !places.is_empty() {
            users.open = true;
            let sample: BTreeSet<&str> = places.iter().map(String::as_str).collect();
            let detail = format!(
                "usingFiles for {name} is a lower bound ({} counted); more places that may use {owner}'s definition: {}: {}.",
                users.files.len(),
                places.len(),
                format_sample(&sample)
            );
            gap(output, &[EXPORT_INDEX], Some(owner), Some(id), detail);
        }
        users
    }

    fn open_places(
        &self,
        name: &'a str,
        owner: &'a str,
        id: &str,
        users: &Users<'a>,
    ) -> BTreeSet<String> {
        let known = |file: &str| {
            file == owner || users.files.contains(file) || users.packages.contains(file)
        };
        let opens = |name: &str| self.open.get(name).into_iter().flatten();
        let mut places = BTreeSet::new();
        for file in &users.packages {
            if self.broken.contains(file) {
                places.insert(format!("{file} (the name in a file with a syntax error)"));
            } else if self.maybe.contains(&(id, *file)) {
                places.insert(format!("{file} (the name beside its import)"));
            }
        }
        let mut listed = HashSet::new();
        for (name, source) in self.names_of(name, owner, id) {
            for open in opens(name) {
                if open.file == owner || users.files.contains(open.file) {
                    continue;
                }
                // The module has a definition of its own by that name.
                let another = open.module.is_some_and(|module| {
                    module != source && self.defined.contains(&(module, name))
                });
                if !another {
                    listed.insert(open.file);
                    let Open {
                        file, line, reason, ..
                    } = open;
                    places.insert(format!("{file}:{line} ({reason} import)"));
                }
            }
            let stem = module_name(source);
            // Imports of the module that led nowhere.
            let lost: HashSet<&str> = opens(stem).map(|open| open.file).collect();
            let doors = self.doors(source, id);
            for (&file, before) in self.written.get(name).into_iter().flatten() {
                if known(file) || listed.contains(file) {
                    continue;
                }
                let whole = self.whole.get(file);
                let reason = if self.broken.contains(file) {
                    "the name in a file with a syntax error"
                } else if doors.contains(file)
                    || lost.contains(file)
                    || before.contains(stem)
                    || whole.is_some_and(|modules| !modules.is_disjoint(&doors))
                {
                    "the name beside its module"
                } else if self.dynamic.contains(file) {
                    "the name beside a dynamic import"
                } else {
                    continue;
                };
                places.insert(format!("{file} ({reason})"));
            }
        }
        places
    }

    /// The names of a definition, each with a file whose module has it by that name.
    fn names_of(&self, name: &'a str, owner: &'a str, id: &str) -> Vec<(&'a str, &'a str)> {
        let aliases = |key: &str| self.aliases.get(key).into_iter().flatten().copied();
        let mut names = vec![(name, owner)];
        names.extend(aliases(id));
        let mut at = 0;
        while let Some(&(name, _)) = names.get(at) {
            for alias in aliases(name) {
                if !names.contains(&alias) {
                    names.push(alias);
                }
            }
            at += 1;
        }
        names
    }

    /// The files whose module has the definition among its names.
    fn doors(&self, owner: &'a str, id: &str) -> HashSet<&'a str> {
        let mut doors = HashSet::new();
        let mut next = vec![owner];
        next.extend(self.importers.get(id).into_iter().flatten());
        while let Some(file) = next.pop() {
            if doors.insert(file) {
                next.extend(self.stars.get(file).into_iter().flatten());
            }
        }
        doors
    }
}

fn texts<'a>(attrs: &'a Value, key: &str) -> impl Iterator<Item = &'a str> + use<'a> {
    let list = attrs.get(key).and_then(Value::as_array);
    list.into_iter().flatten().filter_map(Value::as_str)
}

fn is_package(file: &str) -> bool {
    file == "__init__.py" || file.ends_with("/__init__.py")
}

/// The name that an import gives the module of a file.
fn module_name(file: &str) -> &str {
    let path = file.strip_suffix("/__init__.py").unwrap_or(file);
    let last = path.rsplit('/').next().unwrap_or(path);
    last.strip_suffix(".py").unwrap_or(last)
}

/// Names what was not read; `true` if it could hold a user of any definition.
fn report_unread(
    providers: &[&ProviderOutput],
    head: &EngineSnapshot,
    broken: &BTreeSet<&str>,
    output: &mut ProviderOutput,
) -> bool {
    if !broken.is_empty() {
        let detail = format!(
            "Python exports may be missing from this list: files with a syntax error: {}: {}.",
            broken.len(),
            format_sample(broken)
        );
        gap(output, &[EXPORT_INDEX], None, None, detail);
    }
    let files = providers.iter().flat_map(|p| &p.universe);
    let mut unread: BTreeSet<&str> = files
        .filter(|file| !head.files.contains_key(*file) && !head.links.contains_key(*file))
        .map(String::as_str)
        .collect();
    let folders = head
        .uncaptured
        .iter()
        .filter(|entry| entry.kind == "directory" && entry.reason != "dependency-or-vcs-directory");
    unread.extend(folders.map(|entry| entry.path.as_str()));
    if !unread.is_empty() {
        let detail = format!(
            "usingFiles may be incomplete: files or folders that may hold Python code and were not read: {}: {}.",
            unread.len(),
            format_sample(&unread)
        );
        gap(output, &[EXPORT_INDEX], None, None, detail);
    }
    !unread.is_empty()
}
