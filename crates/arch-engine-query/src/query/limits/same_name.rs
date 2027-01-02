//! Whether a list of Rust callers is all of them depends on the name, not on the types read: a
//! second function of that name, or a standard method of it, leaves room for a mistake.

use std::collections::HashSet;

use arch_engine_engine::graph::limits::{limit, location};
use arch_engine_types::{EngineEntity, EngineLimit, EngineRelation};

use super::super::rust_names::{Rename, attr, bare_name, is_function};
use super::super::store::{Item, Store};
use super::first_five;
use super::refused::{Asked, Place, candidates, collect_places, is_refused};
use super::trait_reach::{is_call_through_trait, name_of};

/// One limit if a call of the asked functions' names goes elsewhere, or a listed one could.
// @topic query-engine-evaluation
pub(in crate::query) fn same_name_limit(
    store: &Store<'_>,
    input: &[Item<'_>],
) -> Option<EngineLimit> {
    let functions: Vec<&Item<'_>> = input.iter().filter(|item| is_function(item)).collect();
    let provider = functions.first()?.provider.as_str();
    let ids: HashSet<&str> = functions.iter().map(|item| item.id.as_str()).collect();
    let known = store.rust_names();
    let own: HashSet<&str> = functions
        .iter()
        .filter_map(|item| bare_name(item))
        .collect();
    let names = with_renames(&own, &known.renames);
    let quoted = quoted(&own);

    let elsewhere = calls_elsewhere(store, input, &ids, &names);
    if let Some(first) = elsewhere.first() {
        let (calls, go) = match elsewhere.len() {
            1 => ("call", "goes"),
            _ => ("calls", "go"),
        };
        let places = elsewhere
            .iter()
            .map(|place| format!("{}:{} ({})", place.file, place.line, place.reason));
        let detail = format!(
            "{} other {calls} named {quoted} {go} elsewhere, judging by the types written in the source: {}. If such a type was read wrongly, a caller is missing here.",
            elsewhere.len(),
            first_five(places)
        );
        return Some(EngineLimit {
            location: Some(location(&first.file, first.line, first.column)),
            ..limit(provider, "unresolved-call", detail)
        });
    }

    let mut listed = ids.iter().flat_map(|id| store.incoming(id, &["calls"]));
    let standard = listed.clone().any(has_standard_name);
    listed.next()?;
    let named = names.iter().flat_map(|name| known.functions(name));
    let second = named.filter(|entity| !ids.contains(entity.id.as_str()));
    let renamed = known
        .renames
        .iter()
        .filter(|found| names.contains(found.to) && !names.contains(found.from))
        .map(|found| (found.from.to_string(), found.site));
    let mut others: Vec<String> = second
        .map(|entity| (name_of(entity), *entity))
        .chain(renamed)
        .map(|(name, at)| format!("{name} ({}:{})", at.location.file, at.location.line))
        .collect();
    if others.is_empty() && !standard {
        return None;
    }
    others.sort();
    if standard {
        others.insert(0, "a method of standard types".to_string());
    }
    let detail = format!(
        "{quoted} is also the name of {}. The callers listed were told apart by the types written in the source; if one was read wrongly, it is no caller.",
        first_five(others.into_iter())
    );
    Some(EngineLimit {
        location: Some(functions.first()?.location.clone()),
        ..limit(provider, "unresolved-call", detail)
    })
}

fn with_renames<'a>(own: &HashSet<&'a str>, renames: &[Rename<'a>]) -> HashSet<&'a str> {
    let mut names = own.clone();
    loop {
        let known = names.len();
        for Rename { from, to, .. } in renames {
            if names.contains(from) {
                names.insert(to);
            }
        }
        if names.len() == known {
            return names;
        }
    }
}

/// The calls of these names that the answer neither lists nor reports as possible already.
fn calls_elsewhere(
    store: &Store<'_>,
    input: &[Item<'_>],
    ids: &HashSet<&str>,
    names: &HashSet<&str>,
) -> Vec<Place> {
    let asked = Asked::new(input);
    let named = names.iter().flat_map(|name| store.rust_names().calls(name));
    let calls = named.copied().filter(|call| {
        call.to.as_deref().is_none_or(|to| !ids.contains(to))
            && !(is_refused(call) && asked.may_be_reached_by(call))
            && !is_call_through_trait(store, call, ids)
    });
    collect_places(store, calls.map(|call| (call, destination(store, call))))
}

fn destination(store: &Store<'_>, call: &EngineRelation) -> String {
    let name_and_file = |entity: &EngineEntity| {
        // A function inside a function is answered with its module.
        let inner = attr(&call.attrs, "targetName").filter(|_| entity.kind == "module");
        let name = inner.map_or_else(|| name_of(entity), str::to_string);
        format!("{name} in {}", entity.location.file)
    };
    if let Some(entity) = call.to.as_deref().and_then(|to| store.get(to)) {
        return name_and_file(entity);
    }
    if attr(&call.attrs, "reason") == Some("local") {
        return "a local value".to_string();
    }
    let possible = candidates(call).and_then(|mut ids| ids.next());
    possible
        .and_then(|id| store.get(id))
        .map_or("outside the repository".to_string(), |entity| {
            format!("perhaps {}", name_and_file(entity))
        })
}

fn has_standard_name(call: &EngineRelation) -> bool {
    let attrs = call.attrs.as_ref();
    attrs.is_some_and(|attrs| attrs["standardName"] == true)
}

fn quoted(names: &HashSet<&str>) -> String {
    let mut names: Vec<&str> = names.iter().copied().collect();
    names.sort_unstable();
    first_five(names.into_iter().map(|name| format!("`{name}`")))
}
