//! arch-engine `tree-sitter/python/imports`: import relations and what each bound name means.

mod from_import;
mod members;
mod relations;

use members::ImportedMember;
use relations::Relations;
use std::collections::{HashMap, HashSet};

use super::Extracted;
use super::extract_imports::{Import, ImportKind};
use super::roots::{PathIndex, Target};
use arch_engine_types::EngineSnapshot;
use arch_engine_types::ts_types::{EngineEntity, EngineRelation};

#[derive(Clone)]
pub(super) struct Failure {
    pub(super) reason: &'static str,
    pub(super) detail: String,
    pub(super) candidate_count: Option<usize>,
}

#[derive(Clone)]
pub(super) enum Symbol {
    External {
        specifier: String,
    },
    Failed(Failure),
    Resolved {
        file: String,
        name: String,
        entity_id: String,
        qualified_name: Option<String>,
    },
}

/// What a module binding stands for.
pub(super) enum ModuleRef {
    File(String),
    Directory(String),
}

pub(super) enum Meaning {
    Conditional(String),
    Reassigned(String),
    Ambiguous {
        detail: String,
        candidate_count: usize,
    },
    Unresolved(String),
    Module {
        target: ModuleRef,
        prefix: Vec<String>,
    },
    External {
        specifier: String,
        prefix: Vec<String>,
    },
    FromSymbol(Symbol),
}

pub(super) struct Bound {
    pub(super) scope_id: String,
    pub(super) name: String,
    pub(super) meaning: Meaning,
}

impl Bound {
    fn new(entry: &Import, meaning: Meaning) -> Self {
        Self {
            scope_id: entry.scope_id.clone(),
            name: entry.bound_name.clone(),
            meaning,
        }
    }
}

pub(super) struct Resolver<'a> {
    extracted: HashMap<&'a str, &'a Extracted>,
    entities: &'a HashMap<&'a str, Vec<&'a EngineEntity>>,
    modules: &'a HashMap<String, String>,
    paths: PathIndex<'a>,
}

impl<'a> Resolver<'a> {
    pub(super) fn new(
        extracted: &[(&'a str, &'a Extracted)],
        entities: &'a HashMap<&'a str, Vec<&'a EngineEntity>>,
        modules: &'a HashMap<String, String>,
        snapshot: &'a EngineSnapshot,
    ) -> Self {
        Self {
            extracted: extracted.iter().copied().collect(),
            entities,
            modules,
            paths: PathIndex::new(snapshot.files.keys().map(String::as_str)),
        }
    }

    /// What `from <module_file> import <name>` gets, following static re-exports.
    pub(super) fn module_member(&self, module_file: &str, name: &str) -> Symbol {
        self.member(module_file, name, 0, &mut HashSet::new())
    }

    fn member(
        &self,
        module_file: &str,
        name: &str,
        depth: usize,
        visited: &mut HashSet<(String, String)>,
    ) -> Symbol {
        let fail = |reason, detail: String| Symbol::Failed(members::failed(reason, detail));
        if depth > 8 {
            return fail(
                "unresolved",
                format!("re-export depth exceeded while resolving '{name}'"),
            );
        }
        if !visited.insert((module_file.to_string(), name.to_string())) {
            return fail(
                "unresolved",
                format!("re-export cycle while resolving '{name}'"),
            );
        }
        let extracted = self.extracted.get(module_file);
        let scope = extracted.and_then(|e| e.scopes.get("module"));
        let (Some(extracted), Some(scope)) = (extracted, scope) else {
            return fail(
                "unresolved",
                format!("module '{module_file}' has no extracted scope"),
            );
        };
        match members::lookup(
            module_file,
            name,
            &scope.bindings,
            &extracted.imports,
            scope.last_star_import_order,
            self.entities.get(module_file).map(Vec::as_slice),
        ) {
            members::Lookup::Symbol(symbol) => symbol,
            members::Lookup::Reexport(entry) => {
                let target = self
                    .paths
                    .resolve(entry.dots, &entry.module_path, module_file);
                let imported = entry.imported_name.as_deref().unwrap_or_default();
                self.imported_member(&target, imported, depth + 1, visited)
                    .symbol
            }
        }
    }

    fn child_module(&self, base: &Target, name: &str) -> Target {
        let from = match base {
            Target::Module { file, .. } => file.clone(),
            Target::Namespace { dir, .. } => format!("{dir}/__init__.py"),
            _ => return base.clone(),
        };
        let mut target = self.paths.resolve(1, name, &from);
        if base.in_script_folder() {
            target.mark_script_folder();
        }
        target
    }

    fn imported_member(
        &self,
        target: &Target,
        name: &str,
        depth: usize,
        visited: &mut HashSet<(String, String)>,
    ) -> ImportedMember {
        let (file, is_package) = match target {
            Target::External { specifier } => {
                return ImportedMember::symbol(Symbol::External {
                    specifier: specifier.clone(),
                });
            }
            Target::Ambiguous { .. } | Target::Unresolved { .. } => {
                return ImportedMember::symbol(members::target_failure(target));
            }
            Target::Namespace { dir, .. } => {
                let submodule = self.child_module(target, name);
                return members::namespace_member(name, dir, submodule);
            }
            Target::Module {
                file, is_package, ..
            } => (file, *is_package),
        };
        let symbol = self.member(file, name, depth, visited);
        let has_scope = self
            .extracted
            .get(file.as_str())
            .is_some_and(|e| e.scopes.contains_key("module"));
        if !is_package || !has_scope {
            return ImportedMember::symbol(symbol);
        }
        let submodule = self.child_module(target, name);
        members::package_member(name, symbol, submodule)
    }

    fn resolve_entry(
        &self,
        relations: &mut Relations<'_>,
        bindings: &mut Vec<Bound>,
        file: &str,
        entry: &Import,
    ) {
        match entry.kind {
            ImportKind::Star => {
                let target = self.paths.resolve(entry.dots, &entry.module_path, file);
                relations.record(file, entry, &target, None);
            }
            ImportKind::Import => {
                let target = self.paths.resolve(0, &entry.full_module_path, file);
                let segments: Vec<&str> = entry.full_module_path.split('.').collect();
                if entry.alias.is_none() && segments.len() > 1 && target.is_local() {
                    for end in 1..=segments.len() {
                        let prefix = self.paths.resolve(0, &segments[..end].join("."), file);
                        let names = segments[..end].iter().map(ToString::to_string).collect();
                        members::add_binding(bindings, entry, &prefix, names);
                    }
                } else {
                    members::add_binding(bindings, entry, &target, members::default_prefix(entry));
                }
                relations.record(file, entry, &target, None);
            }
            ImportKind::From => self.resolve_from(relations, bindings, file, entry),
        }
    }

    fn resolve_from(
        &self,
        relations: &mut Relations<'_>,
        bindings: &mut Vec<Bound>,
        file: &str,
        entry: &Import,
    ) {
        let base = self.paths.resolve(entry.dots, &entry.module_path, file);
        let Some((imported, is_submodule)) = from_import::search(&base, entry, |base, name| {
            self.imported_member(base, name, 0, &mut HashSet::new())
        }) else {
            members::add_binding(bindings, entry, &base, members::default_prefix(entry));
            relations.record(file, entry, &base, None);
            return;
        };
        let bound_target = imported.submodule.as_ref().unwrap_or(&base);
        let symbol = (!is_submodule).then_some(&imported.symbol);
        let target = match symbol {
            Some(Symbol::Failed(_)) => &base,
            _ => bound_target,
        };
        relations.record(file, entry, target, symbol);
        let Some(meaning) = from_import::meaning(entry, is_submodule, imported.symbol) else {
            members::add_binding(
                bindings,
                entry,
                bound_target,
                members::default_prefix(entry),
            );
            return;
        };
        bindings.push(Bound::new(entry, meaning));
    }

    pub(super) fn resolve_imports(
        &self,
        extracted: &[(&'a str, &'a Extracted)],
    ) -> (Vec<EngineRelation>, HashMap<&'a str, Vec<Bound>>) {
        let mut relations = Relations::new(self.modules);
        let mut bound = HashMap::new();
        for &(file, facts) in extracted {
            let mut bindings = Vec::new();
            for entry in &facts.imports {
                self.resolve_entry(&mut relations, &mut bindings, file, entry);
            }
            bound.insert(file, bindings);
        }
        (relations.into_rows(), bound)
    }
}
