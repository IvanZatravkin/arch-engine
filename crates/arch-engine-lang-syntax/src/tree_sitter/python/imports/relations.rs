//! One `imports` relation per importing site and target, with the names it binds.

use std::collections::HashMap;

use indexmap::{IndexMap, IndexSet};
use serde_json::{Map, Value, json};

use super::super::extract_imports::{Import, ImportKind};
use super::super::roots::Target;
use super::{Failure, Symbol, from_import};
use arch_engine_types::ts_types::{EngineLocation, EngineRelation};

const PROVIDER: &str = "python";

#[derive(Default)]
struct Named {
    names: IndexSet<String>,
    /// The id of the definition that an imported name always stands for.
    definitions: Map<String, Value>,
    /// Definitions that a conditional import may bind, by their own names. `*` is every public name.
    open: IndexSet<String>,
    /// What a module's import calls a name, to the name it imports.
    aliases: Map<String, Value>,
}

pub(super) struct Relations<'a> {
    modules: &'a HashMap<String, String>,
    rows: IndexMap<(String, String), (EngineRelation, Named)>,
}

impl<'a> Relations<'a> {
    pub(super) fn new(modules: &'a HashMap<String, String>) -> Self {
        Self {
            modules,
            rows: IndexMap::new(),
        }
    }

    /// `symbol` is what the name stands for; `None` for a module or a star import.
    pub(super) fn record(
        &mut self,
        file: &str,
        entry: &Import,
        target: &Target,
        symbol: Option<&Symbol>,
    ) {
        let failure = match symbol {
            Some(Symbol::Failed(failure)) => Some(failure),
            _ => None,
        };
        let relation = self.relation(file, entry, target, failure);
        let end = relation.to.as_ref().or(relation.to_text.as_ref());
        let key = (relation.from.clone(), end.cloned().unwrap_or_default());
        let imported = entry
            .imported_name
            .clone()
            .unwrap_or_else(|| entry.full_module_path.clone());
        let (_, named) = self
            .rows
            .entry(key)
            .or_insert_with(|| (relation, Named::default()));
        match symbol {
            Some(Symbol::Resolved { name, .. }) if entry.conditional => {
                named.open.insert(name.clone());
            }
            Some(Symbol::Resolved { entity_id, .. }) => {
                named.definitions.insert(imported.clone(), json!(entity_id));
            }
            None if entry.kind == ImportKind::Star && target.is_local() => {
                named.open.insert("*".to_string());
            }
            _ => {}
        }
        if let Some(alias) = entry.alias.as_ref().filter(|alias| **alias != imported)
            && entry.kind == ImportKind::From
            && entry.scope_id == "module"
            && !matches!(target, Target::External { .. })
        {
            named.aliases.insert(alias.clone(), json!(imported));
        }
        named.names.insert(imported);
    }

    fn relation(
        &self,
        file: &str,
        entry: &Import,
        target: &Target,
        failure: Option<&Failure>,
    ) -> EngineRelation {
        let (line, column, end_line, end_column) = entry.site;
        let location = EngineLocation {
            file: file.to_string(),
            line,
            column,
            end_line: Some(end_line),
            end_column: Some(end_column),
        };
        let id = super::super::super::node::site_id_of(PROVIDER, "import", &location);
        let mut attrs = Map::new();
        // Holds the key's position; the collected names replace it.
        attrs.insert("names".to_string(), Value::Null);
        if target.in_script_folder() {
            attrs.insert("rootKind".into(), json!("script-folder"));
        }
        let mut to = None;
        let mut to_text = None;
        let mut resolved = true;
        let mut external = false;
        match target {
            Target::Module { file, .. } => match self.modules.get(file) {
                Some(module) => to = Some(module.clone()),
                None => {
                    resolved = false;
                    to_text = Some(file.clone());
                    attrs.insert("reason".into(), json!("unresolved"));
                    let detail = format!("module file '{file}' has no module entity");
                    attrs.insert("detail".into(), json!(detail));
                }
            },
            Target::Namespace { dir, .. } => {
                to_text = Some(if dir.is_empty() {
                    ".".to_string()
                } else {
                    dir.clone()
                });
            }
            Target::External { specifier } => {
                to_text = Some(specifier.clone());
                external = true;
                attrs.insert("reason".into(), json!("external"));
            }
            Target::Ambiguous { detail, .. } | Target::Unresolved { detail } => {
                resolved = false;
                to_text = Some(match &entry.imported_name {
                    None => from_import::specifier(entry),
                    Some(name) => format!("{}.{name}", from_import::specifier(entry)),
                });
                let count = match target {
                    Target::Ambiguous {
                        candidate_count, ..
                    } => Some(candidate_count),
                    _ => None,
                };
                let reason = if count.is_some() {
                    "ambiguous"
                } else {
                    "unresolved"
                };
                attrs.insert("reason".into(), json!(reason));
                attrs.insert("detail".into(), json!(detail));
                if let Some(count) = count {
                    attrs.insert("candidateCount".into(), json!(count));
                }
            }
        }
        if let Some(failure) = failure {
            resolved = false;
            to = None;
            let dotted = format!(
                "{}.{}",
                from_import::specifier(entry),
                entry.imported_name.as_deref().unwrap_or("")
            );
            to_text = Some(dotted.strip_suffix('.').unwrap_or(&dotted).to_string());
            attrs.insert("reason".into(), json!(failure.reason));
            attrs.insert("detail".into(), json!(failure.detail));
            if let Some(count) = failure.candidate_count {
                attrs.insert("candidateCount".into(), json!(count));
            }
        }
        if to.is_none() && to_text.is_none() {
            to_text = Some(from_import::specifier(entry));
        }
        EngineRelation {
            kind: "imports".to_string(),
            from: id.clone(),
            to,
            to_text,
            external: external.then_some(true),
            site: Some(id),
            provider: PROVIDER.to_string(),
            location,
            certainty: "syntax".to_string(),
            resolved,
            attrs: Some(Value::Object(attrs)),
        }
    }

    pub(super) fn into_rows(self) -> Vec<EngineRelation> {
        self.rows
            .into_values()
            .map(|(mut relation, named)| {
                if let Some(attrs) = relation.attrs.as_mut() {
                    attrs["names"] = json!(named.names);
                    if !named.definitions.is_empty() {
                        attrs["definitions"] = Value::Object(named.definitions);
                    }
                    if !named.open.is_empty() {
                        attrs["open"] = json!(named.open);
                    }
                    if !named.aliases.is_empty() {
                        attrs["aliases"] = Value::Object(named.aliases);
                    }
                }
                relation
            })
            .collect()
    }
}
