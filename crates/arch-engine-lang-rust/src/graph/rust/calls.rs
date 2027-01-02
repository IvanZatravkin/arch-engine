//! Call relations: what `types` decided about each call, tied to the emitted entities.

use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value, json};

use super::emit::relation;
use super::syntax::plain;
use super::types::{
    CallResolution, Callee, Calls, Open, Outcome, Override, TraitMethod, Use, is_standard_name,
};
use arch_engine_types::ts_types::{EngineEntity, EngineLocation, EngineRelation};

type Attrs = Map<String, Value>;

struct Targets<'a> {
    /// By file; its first declaration or site where no crate reaches the file.
    modules: HashMap<&'a str, &'a EngineEntity>,
    /// By file, name and end.
    declared: HashMap<(&'a str, &'a str, (u32, u32)), &'a EngineEntity>,
}

pub(super) fn build_call_relations(
    entities: &[EngineEntity],
    calls: &Calls,
) -> Vec<EngineRelation> {
    let targets = Targets::new(entities);
    let (loose, at_sites): (Vec<_>, Vec<_>) =
        calls.calls.iter().partition(|call| has_no_site(call));
    let by_end: HashMap<(&str, (u32, u32)), &CallResolution> = at_sites
        .into_iter()
        .map(|call| ((call.file.as_str(), call.end), call))
        .collect();
    let sites = entities
        .iter()
        .filter(|site| site.kind == "site" && site.subkind.as_deref() == Some("call"))
        .map(|site| {
            let file = site.location.file.as_str();
            let call = end_of(&site.location).and_then(|end| by_end.get(&(file, end)).copied());
            targets.call(site, site.location.clone(), call)
        });
    let functions: HashSet<&str> = entities
        .iter()
        .filter(|found| matches!(found.subkind.as_deref(), Some("function" | "method")))
        .filter_map(|found| found.name.as_deref())
        .collect();
    let loose = loose.into_iter().filter_map(|call| {
        if call.outcome == Outcome::OutsideTree && !functions.contains(call.name.as_deref()?) {
            return None;
        }
        let module = targets.modules.get(call.file.as_str())?;
        let location = EngineLocation {
            file: call.file.clone(),
            line: call.start.0,
            column: call.start.1,
            end_line: Some(call.end.0),
            end_column: Some(call.end.1),
        };
        Some(targets.call(module, location, Some(call)))
    });
    let overrides = calls
        .overrides
        .iter()
        .filter_map(|found| targets.overrides(found));
    let uses = calls.uses.iter().filter_map(|found| targets.uses(found));
    sites.chain(loose).chain(overrides).chain(uses).collect()
}

/// Names in unread macros and functions used as values are no calls in the text.
fn has_no_site(call: &CallResolution) -> bool {
    matches!(
        call.outcome,
        Outcome::OutsideTree
            | Outcome::Open {
                reason: Open::UnreadMacro | Open::Value,
                ..
            }
    )
}

fn end_of(location: &EngineLocation) -> Option<(u32, u32)> {
    location.end_line.zip(location.end_column)
}

fn set(attrs: &mut Attrs, key: &str, value: impl Into<Value>) {
    attrs.insert(key.to_string(), value.into());
}

fn reason(open: Open) -> &'static str {
    match open {
        Open::Dispatch => "dispatch",
        Open::Ambiguous => "ambiguous",
        Open::Unresolved => "unresolved",
        Open::UnreadMacro => "unread-macro",
        Open::Value => "value",
    }
}

impl<'a> Targets<'a> {
    fn new(entities: &'a [EngineEntity]) -> Self {
        let mut modules = HashMap::new();
        let mut declared = HashMap::new();
        for found in entities {
            let file = found.location.file.as_str();
            match found.kind.as_str() {
                "module" => {
                    modules.entry(file).or_insert(found);
                }
                "declaration" | "member" => {
                    if let (Some(name), Some(end)) = (&found.name, end_of(&found.location)) {
                        let name = plain(name);
                        declared.entry((file, name, end)).or_insert(found);
                        modules.entry(file).or_insert(found);
                    }
                }
                _ => {}
            }
        }
        for site in entities.iter().filter(|found| found.kind == "site") {
            modules.entry(site.location.file.as_str()).or_insert(site);
        }
        Self { modules, declared }
    }

    /// Names in an unread macro and in a file outside the tree are relations of their own.
    fn names_are_listed(&self, site: &EngineEntity) -> bool {
        let of_macro = site
            .attrs
            .as_ref()
            .is_some_and(|attrs| attrs["callKind"] == "macro");
        let holder = self.modules.get(site.location.file.as_str());
        of_macro || holder.is_some_and(|holder| holder.kind != "module")
    }

    fn entity(&self, callee: &Callee) -> Option<&'a EngineEntity> {
        self.declared
            .get(&(callee.file.as_str(), callee.name.as_str(), callee.end))
            .copied()
    }

    fn call(
        &self,
        from: &EngineEntity,
        location: EngineLocation,
        call: Option<&CallResolution>,
    ) -> EngineRelation {
        let mut found = relation("calls", &from.id, "", location);
        found.to = None;
        let mut attrs = Map::new();
        match call.map(|call| &call.outcome) {
            Some(Outcome::Settled(callee)) => self.settle(callee.get(), &mut found, &mut attrs),
            Some(Outcome::ThroughTrait(callee)) => {
                self.settle(callee.get(), &mut found, &mut attrs);
                set(&mut attrs, "via", "trait");
            }
            Some(Outcome::External(_)) => {
                found.external = Some(true);
                set(&mut attrs, "reason", "external");
            }
            Some(Outcome::Local) => set(&mut attrs, "reason", "local"),
            Some(Outcome::Open {
                reason: open,
                candidates,
            }) => {
                found.resolved = false;
                set(&mut attrs, "reason", reason(*open));
                if *open == Open::Ambiguous {
                    set(&mut attrs, "candidateCount", candidates.len());
                }
                self.list_candidates(candidates, &mut attrs);
            }
            // Without `candidates` it counts for every function of that name.
            Some(Outcome::OutsideTree) => {
                found.resolved = false;
                set(&mut attrs, "reason", "outside-tree");
            }
            // Without `candidates` and a name it counts for every function.
            None => {
                found.resolved = false;
                set(&mut attrs, "reason", "unresolved");
                if self.names_are_listed(from) {
                    self.list_candidates(&[], &mut attrs);
                }
            }
        }
        if let Some(call) = call {
            if !found.resolved
                && let Some(name) = call.name.as_deref().filter(|name| !name.is_empty())
            {
                set(&mut attrs, "calleeName", name);
            }
            if found.to.is_none()
                && let Some(detail) = &call.detail
            {
                set(&mut attrs, "detail", detail.as_str());
            }
        }
        if found.to.is_none() {
            found.to_text = call
                .map(|call| call.text.clone())
                .or_else(|| from.text.clone())
                .or_else(|| Some(String::new()));
        }
        found.attrs = Some(Value::Object(attrs));
        found
    }

    /// A declaration that is no entity of its own, such as a function inside a function, is
    /// answered with its module.
    fn settle(&self, callee: &Callee, found: &mut EngineRelation, attrs: &mut Attrs) {
        let entity = self.entity(callee);
        let module = self.modules.get(callee.file.as_str()).copied();
        let Some(target) = entity.or(module) else {
            found.resolved = false;
            set(attrs, "reason", "unresolved");
            return;
        };
        set(attrs, "targetFile", callee.file.as_str());
        set(attrs, "targetName", callee.name.as_str());
        if let Some(entity) = entity {
            let qualified = entity.qualified_name.as_deref();
            set(
                attrs,
                "targetQualifiedName",
                qualified.unwrap_or(&callee.name),
            );
            if is_standard_name(&callee.name) {
                set(attrs, "standardName", true);
            }
        }
        found.to = Some(target.id.clone());
    }

    fn list_candidates(&self, candidates: &[Callee], attrs: &mut Attrs) {
        let mut ids: Vec<&str> = candidates
            .iter()
            .filter_map(|callee| self.entity(callee))
            .map(|entity| entity.id.as_str())
            .collect();
        ids.sort_unstable();
        ids.dedup();
        set(attrs, "candidates", ids);
    }

    /// Only the count of an export's users reads these: they are no calls. `targetFile` is the
    /// file that declares the name; where it is open, the module whose every name is meant.
    fn uses(&self, found: &Use) -> Option<EngineRelation> {
        let from = self.modules.get(found.file.as_str())?;
        let attrs = if found.settled {
            json!({"targetFile": found.module, "targetName": found.text, "module": found.is_module})
        } else {
            json!({"definition": found.definition, "targetFile": found.module})
        };
        Some(EngineRelation {
            to: None,
            to_text: Some(found.text.clone()),
            resolved: found.settled,
            attrs: Some(attrs),
            ..relation("uses-name", &from.id, "", from.location.clone())
        })
    }

    fn overrides(&self, found: &Override) -> Option<EngineRelation> {
        let from = self.entity(&found.implementation)?;
        let mut relation = relation("overrides", &from.id, "", from.location.clone());
        relation.to = None;
        match &found.method {
            TraitMethod::Own(callee) => relation.to = Some(self.entity(callee)?.id.clone()),
            TraitMethod::Outside(name) => {
                relation.external = Some(true);
                relation.to_text = Some(name.clone());
            }
        }
        Some(relation)
    }
}
