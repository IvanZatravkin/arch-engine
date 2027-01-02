//! Imports whose target wasn't found. Each language records them in another way: as a relation,
//! as a site, or only as a gap.

use std::collections::HashSet;

use arch_engine_types::EngineLocation;
use arch_engine_types::ts_types::{EngineEntity, EngineRelation};
use serde_json::{Value, json};

use super::schema::attr;
use super::store::Store;
use super::traverse::is_import_site;

type Place = (String, u32, String);

fn place(at: &EngineLocation, specifier: &str) -> Place {
    (at.file.clone(), at.line, specifier.to_string())
}

fn specifier_of(attrs: &Option<Value>) -> Option<&str> {
    attr(attrs, "specifier").and_then(Value::as_str)
}

pub(super) fn site_name(store: &Store<'_>, relation: &EngineRelation) -> Option<String> {
    let site = store.get(relation.site.as_deref()?)?;
    site.name
        .as_deref()
        .or(site.text.as_deref())
        .map(str::to_string)
}

/// The names an import is listed by, the same whether its target is found or not.
///
/// A Python relation carries the imported names and no specifier. It gets one name per imported
/// name, because one that wasn't resolved has that, and a missing `pkg.b` counts as outside. `from .b import *` and
/// `from .b import b` carry the same names, so both are `.b`.
pub(super) fn names(store: &Store<'_>, relation: &EngineRelation) -> Vec<String> {
    let listed = || {
        let names = attr(&relation.attrs, "names")?.as_array()?;
        let module = site_name(store, relation)?;
        let whole = module.trim_start_matches('.');
        let dot = if whole.is_empty() { "" } else { "." };
        let name = |name: &str| match name == whole {
            true => module.to_string(),
            false => format!("{module}{dot}{name}"),
        };
        Some(names.iter().filter_map(Value::as_str).map(name).collect())
    };
    let given = specifier_of(&relation.attrs).map(|name| vec![name.to_string()]);
    given
        .or_else(listed)
        .unwrap_or_else(|| relation.to_text.iter().cloned().collect())
}

/// One row per import, without those that `relations` already resolves.
pub(super) fn rows<'a, 'i>(
    store: &Store<'a>,
    modules: &[&EngineEntity],
    input: impl Iterator<Item = &'i EngineEntity>,
    relations: &[&'a EngineRelation],
    uncertain: impl Iterator<Item = &'a EngineRelation>,
) -> Vec<EngineEntity> {
    let mut rows = Vec::new();
    let mut seen: HashSet<Place> = HashSet::new();
    let mut add = |seen: &mut HashSet<Place>, provider: &str, at: &EngineLocation, name: &str| {
        if seen.insert(place(at, name)) {
            rows.push(row(provider, at, name));
        }
    };
    for relation in uncertain {
        for name in names(store, relation) {
            add(&mut seen, &relation.provider, &relation.location, &name);
        }
    }
    for relation in relations {
        let names = names(store, relation);
        seen.extend(names.iter().map(|name| place(&relation.location, name)));
    }
    let related: HashSet<&str> = relations.iter().filter_map(|r| r.site.as_deref()).collect();

    let chosen: Vec<&EngineEntity> = input.filter(|entity| is_import_site(entity)).collect();
    let held = store.descendants(modules.iter().map(|module| module.id.as_str()));
    for site in held.into_iter().chain(chosen.iter().copied()) {
        if is_import_site(site)
            && !related.contains(site.id.as_str())
            && attr(&site.attrs, "resolved") == Some(&Value::Bool(false))
            && let Some(name) = specifier_of(&site.attrs).or(site.text.as_deref())
        {
            add(&mut seen, &site.provider, &site.location, name);
        }
    }

    let files: HashSet<&str> = modules.iter().map(|m| m.location.file.as_str()).collect();
    for limit in store.engine().read_limits(None) {
        let Some(gap) = &limit.import_gap else {
            continue;
        };
        let at = &gap.location;
        let wanted = files.contains(at.file.as_str())
            || chosen.iter().any(|site| {
                site.location.file == at.file
                    && site.location.line == at.line
                    && specifier_of(&site.attrs).or(site.name.as_deref()) == Some(&gap.specifier)
            });
        if wanted && matches!(limit.kind.as_str(), "unresolved-import" | "uncaptured") {
            add(&mut seen, &limit.provider, at, &gap.specifier);
        }
    }
    rows
}

fn row(provider: &str, at: &EngineLocation, specifier: &str) -> EngineEntity {
    EngineEntity {
        id: format!(
            "query:link:v1:unresolved:{}",
            json!([provider, at, specifier])
        ),
        kind: "link".into(),
        subkind: None,
        provider: "query".into(),
        name: Some(specifier.to_string()),
        qualified_name: None,
        exported: None,
        location: at.clone(),
        certainty: "syntax".into(),
        text: None,
        attrs: Some(json!({ "resolved": false })),
    }
}
