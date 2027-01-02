//! Which Rust files write a name at all, whatever it means there.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use arch_engine_lang_rust::rust_identifiers;
use arch_engine_types::EngineEntity;
use arch_engine_types::graph::ProviderOutput;
use arch_engine_types::languages::{Collector, language_for_path};

use super::{attr_str, is_rust_provider};

pub(super) struct RustText<'a> {
    /// The files with a name; `true` where it stands outside `pub use` too.
    written: HashMap<&'a str, HashMap<&'a str, bool>>,
    /// As `x.name()` or `path::name`.
    as_member: HashMap<&'a str, HashSet<&'a str>>,
    /// A trait's methods, by the trait's file and qualified name.
    methods: HashMap<(&'a str, &'a str), Vec<&'a str>>,
    /// The new names that a `use` gives to a name.
    renamed: HashMap<&'a str, Vec<&'a str>>,
    /// The files that write `super`, by each module that may be around them.
    below: HashMap<&'a str, HashSet<&'a str>>,
    /// The files that pass everything inside a name on, with `pub use name::*`.
    passed_on: HashMap<&'a str, HashSet<&'a str>>,
    /// Files read by name only that define a macro, which any file may call.
    with_macros: HashSet<&'a str>,
}

impl<'a> RustText<'a> {
    /// In the files of `by_name_only` every word counts, also in what looks like a comment or a
    /// string: after a parse error nobody knows where one ends.
    pub(super) fn read(
        files: &'a BTreeMap<String, String>,
        code: &'a [ProviderOutput],
        by_name_only: &BTreeSet<&str>,
    ) -> Self {
        let mut text = Self {
            written: HashMap::new(),
            as_member: HashMap::new(),
            methods: HashMap::new(),
            renamed: HashMap::new(),
            below: HashMap::new(),
            passed_on: HashMap::new(),
            with_macros: HashSet::new(),
        };
        // By a file, each `mod` that leads to it: where it stands, and its qualified name.
        let mut mounts: HashMap<&str, Vec<(&str, &str)>> = HashMap::new();
        let rust = code.iter().filter(|p| is_rust_provider(&p.provider));
        for entity in rust.flat_map(|p| &p.entities) {
            let path = entity.qualified_name.as_deref().unwrap_or_default();
            if let Some((owner, method)) = path.rsplit_once('.') {
                let key = (entity.location.file.as_str(), owner);
                text.methods.entry(key).or_default().push(plain(method));
            }
            if let Some((from, to)) = rename(entity) {
                text.renamed.entry(from).or_default().push(to);
            }
            if let Some(name) = passed_on(entity) {
                let files = text.passed_on.entry(name).or_default();
                files.insert(&entity.location.file);
            }
            if entity.kind == "declaration"
                && let Some(target) = attr_str(&entity.attrs, "targetFile")
                && let Some(name) = entity.qualified_name.as_deref().or(entity.name.as_deref())
            {
                let places = mounts.entry(target).or_default();
                places.push((&entity.location.file, name));
            }
        }
        for (file, source) in files {
            if by_name_only.contains(file.as_str()) {
                text.add_words(file, source);
                continue;
            }
            if language_for_path(file).is_some_and(|found| found.collector == Collector::Rust) {
                for found in rust_identifiers(source) {
                    let files = text.written.entry(found.name).or_default();
                    *files.entry(file).or_default() |= !found.reexported;
                    if found.member {
                        text.as_member.entry(found.name).or_default().insert(file);
                    }
                }
            }
        }
        let through_parent: Vec<&str> = text.files_with("super", true).collect();
        for file in through_parent {
            for module in modules_around(file, &mounts) {
                text.below.entry(module).or_default().insert(file);
            }
        }
        text
    }

    fn add_words(&mut self, file: &'a str, source: &'a str) {
        for statement in source.split(';') {
            let words = statement.split(|c: char| c != '_' && !c.is_alphanumeric());
            let words: Vec<&str> = words.filter(|word| !word.is_empty()).collect();
            for word in &words {
                self.written.entry(word).or_default().insert(file, true);
                self.as_member.entry(word).or_default().insert(file);
            }
            if words.contains(&"macro_rules") {
                self.with_macros.insert(file);
            }
            if words.contains(&"use") {
                for word in words.iter().filter(|_| statement.contains('*')) {
                    self.passed_on.entry(word).or_default().insert(file);
                }
                for found in words.windows(3).filter(|found| found[1] == "as") {
                    self.renamed.entry(found[0]).or_default().push(found[2]);
                }
            }
        }
    }

    /// With `passed_on`, files where the name stands only in `pub use` count as well.
    pub(super) fn files_with(&self, name: &str, passed_on: bool) -> impl Iterator<Item = &'a str> {
        let files = self.written.get(plain(name)).into_iter().flatten();
        files.filter_map(move |(file, used)| (*used || passed_on).then_some(*file))
    }

    /// Counting this file says nothing about the files that call its macros.
    pub(super) fn may_pass_on_by_macro(&self, file: &str) -> bool {
        self.with_macros.contains(file)
    }

    /// In these files `super` may mean the module.
    pub(super) fn files_below(&self, module: &str) -> impl Iterator<Item = &'a str> {
        self.below.get(module).into_iter().flatten().copied()
    }

    /// Who uses what is inside the name may do so through these files, without the name.
    pub(super) fn files_passing_on(&self, name: &str) -> impl Iterator<Item = &'a str> {
        self.passed_on.get(name).into_iter().flatten().copied()
    }

    /// The name and every name that some `use` gives to it, whatever it means there.
    pub(super) fn names_of(&self, name: &'a str) -> HashSet<&'a str> {
        let (mut names, mut open) = (HashSet::new(), vec![name]);
        while let Some(name) = open.pop() {
            if names.insert(name) {
                open.extend(self.renamed.get(name).into_iter().flatten());
            }
        }
        names
    }

    /// A file calls a trait's method without writing the trait's name.
    pub(super) fn files_calling_methods_of(&self, decl: &EngineEntity) -> HashSet<&'a str> {
        let path = decl.qualified_name.as_deref().or(decl.name.as_deref());
        let key = (decl.location.file.as_str(), path.unwrap_or_default());
        let methods = self.methods.get(&key).into_iter().flatten();
        let files = methods.filter_map(|method| self.as_member.get(method));
        files.flatten().copied().collect()
    }
}

/// `from` and `to` of `use path::from as to`.
fn rename(site: &EngineEntity) -> Option<(&str, &str)> {
    let to = attr_str(&site.attrs, "renamedTo")?;
    let path = attr_str(&site.attrs, "targetPath")?;
    let from = path.trim_end_matches("::self").rsplit("::").next()?;
    Some((plain(from), plain(to)))
}

/// `name` of `pub use path::name::*`.
fn passed_on(site: &EngineEntity) -> Option<&str> {
    let path = attr_str(&site.attrs, "targetPath")?.strip_suffix("::*")?;
    let reexported = attr_str(&site.attrs, "importKind") == Some("re-export");
    reexported.then(|| plain(path.rsplit("::").next().unwrap_or(path)))
}

/// Names of modules around the file: its folders, and those that its `mod` stands in.
fn modules_around<'a>(
    start: &'a str,
    mounts: &HashMap<&str, Vec<(&'a str, &'a str)>>,
) -> HashSet<&'a str> {
    let mut names: HashSet<&str> = start.split('/').collect();
    let (mut open, mut seen) = (vec![start], HashSet::new());
    while let Some(file) = open.pop() {
        for &(owner, path) in mounts.get(file).into_iter().flatten() {
            // The file's own name does not stand around it.
            let inside = usize::from(file == start);
            names.extend(path.rsplit('.').skip(inside).map(plain));
            if seen.insert(owner) {
                open.push(owner);
            }
        }
    }
    names
}

pub(super) fn plain(name: &str) -> &str {
    name.strip_prefix("r#").unwrap_or(name)
}
