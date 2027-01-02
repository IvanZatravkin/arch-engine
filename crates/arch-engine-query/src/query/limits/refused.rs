use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use arch_engine_engine::graph::limits::{limit, location};
use arch_engine_engine::snapshot::js_locale_cmp;
use arch_engine_types::{EngineLimit, EngineRelation};
use indexmap::IndexMap;
use serde_json::Value;

use super::super::store::{Item, Store};

fn relation_reason(relation: &EngineRelation) -> Option<&str> {
    relation.attrs.as_ref()?.get("reason")?.as_str()
}

pub(in crate::query) fn is_refused(relation: &EngineRelation) -> bool {
    relation.kind == "calls" && !relation.resolved && relation_reason(relation).is_some()
}

/// A refused call that names another callee cannot reach the target.
pub(in crate::query) fn names_another(
    relation: &EngineRelation,
    target: Option<&str>,
    names: Option<&HashSet<&str>>,
) -> bool {
    let callee = relation
        .attrs
        .as_ref()
        .and_then(|a| a.get("calleeName"))
        .and_then(Value::as_str)
        .filter(|name| !name.is_empty());
    match (callee, target) {
        (Some(callee), Some(target)) => callee != target,
        (Some(callee), None) => names.is_some_and(|names| !names.contains(callee)),
        (None, _) => false,
    }
}

/// The functions a question asks about, ready to be compared with every open call.
pub(in crate::query) struct Asked<'i> {
    ids: HashSet<&'i str>,
    /// Per provider, and only when every asked entity is a named declaration or member.
    names: Option<HashMap<&'i str, HashSet<&'i str>>>,
}

impl<'i> Asked<'i> {
    // @topic query-engine-evaluation
    pub(in crate::query) fn new(input: &'i [Item<'_>]) -> Self {
        let name = |asked: &'i Item<'_>| {
            asked
                .name
                .as_deref()
                .filter(|name| !name.is_empty())
                .filter(|_| matches!(asked.kind.as_str(), "declaration" | "member"))
        };
        let names = input.iter().all(|asked| name(asked).is_some()).then(|| {
            let mut names: HashMap<&str, HashSet<&str>> = HashMap::new();
            for asked in input {
                names
                    .entry(asked.provider.as_str())
                    .or_default()
                    .extend(name(asked));
            }
            names
        });
        Self {
            ids: input.iter().map(|asked| asked.id.as_str()).collect(),
            names,
        }
    }

    /// An open call that lists `candidates` reaches only those. Without the list its callee name
    /// decides, as for Python and TypeScript.
    pub(in crate::query) fn may_be_reached_by(&self, relation: &EngineRelation) -> bool {
        match candidates(relation) {
            Some(mut ids) => ids.any(|id| self.ids.contains(id)),
            None => {
                let names = self
                    .names
                    .as_ref()
                    .and_then(|names| names.get(relation.provider.as_str()));
                !names_another(relation, None, names)
            }
        }
    }
}

/// The functions an open call could mean, where its provider lists them.
pub(in crate::query) fn candidates(
    relation: &EngineRelation,
) -> Option<impl Iterator<Item = &str>> {
    let ids = relation.attrs.as_ref()?.get("candidates")?.as_array()?;
    Some(ids.iter().filter_map(Value::as_str))
}

/// A place that may reach the target: a call site, or the own location of a relation that starts
/// at a module.
pub(super) struct Place {
    pub(super) file: String,
    pub(super) line: u32,
    pub(super) column: u32,
    pub(super) to_text: String,
    pub(super) reason: String,
    pub(super) call_site: bool,
}

fn place_of(
    store: &Store<'_>,
    relation: &EngineRelation,
    reason: String,
) -> Option<(String, Place)> {
    let start = store.get(&relation.from)?;
    let (key, at, call_site) = match start.kind.as_str() {
        "site" => (start.id.clone(), &start.location, true),
        // A module can hold several unread names, and each counts at its own location.
        // So does a declaration, where the file belongs to no crate and has no module.
        "module" | "declaration" | "member" => (
            format!(
                "{}@{}:{}:{}",
                start.id, relation.location.file, relation.location.line, relation.location.column
            ),
            &relation.location,
            false,
        ),
        _ => return None,
    };
    let text = relation
        .to_text
        .as_deref()
        .or(start.text.as_deref())
        .unwrap_or_default();
    let place = Place {
        file: at.file.clone(),
        line: at.line,
        column: at.column,
        to_text: text.to_string(),
        reason,
        call_site,
    };
    Some((key, place))
}

fn compare_places(a: &Place, b: &Place) -> Ordering {
    js_locale_cmp(&a.file, &b.file)
        .then(a.line.cmp(&b.line))
        .then(a.column.cmp(&b.column))
        .then_with(|| js_locale_cmp(&a.to_text, &b.to_text))
        .then_with(|| js_locale_cmp(&a.reason, &b.reason))
}

/// Each place once, in file order. Relations from one site are one place; relations from a module
/// are places by their own location.
// @topic query-engine-evaluation
pub(super) fn collect_places<'r>(
    store: &Store<'_>,
    relations: impl IntoIterator<Item = (&'r EngineRelation, String)>,
) -> Vec<Place> {
    let mut by_key: IndexMap<String, Place> = IndexMap::new();
    for (relation, reason) in relations {
        let Some((key, row)) = place_of(store, relation, reason) else {
            continue;
        };
        if by_key
            .get(&key)
            .is_none_or(|previous| compare_places(&row, previous).is_lt())
        {
            by_key.insert(key, row);
        }
    }
    let mut places: Vec<Place> = by_key.into_values().collect();
    places.sort_by(compare_places);
    places
}

/// The reason a call was not resolved, in words a reader of the answer can follow.
fn reason_words(reason: &str) -> &str {
    match reason {
        "unread-macro" => "name in a macro that was not read",
        "outside-tree" => "name in a file that no crate reaches",
        "value" => "function passed on as a value",
        "via trait" => "through a trait method",
        other => other,
    }
}

/// One limit for the places that may reach the target. `verb` says what the step found.
// @topic query-engine-evaluation
pub(super) fn may_reach_limit(
    provider: &str,
    index: usize,
    label: &str,
    verb: &str,
    places: &[Place],
) -> Option<EngineLimit> {
    let first = places.first()?;
    let mut counts: IndexMap<&str, usize> = IndexMap::new();
    for place in places {
        *counts.entry(place.reason.as_str()).or_default() += 1;
    }
    counts.sort_by(|a, _, b, _| js_locale_cmp(a, b));
    let reasons: Vec<String> = counts
        .iter()
        .map(|(reason, count)| format!("{} {count}", reason_words(reason)))
        .collect();
    let shown: Vec<String> = places
        .iter()
        .take(5)
        .map(|place| {
            format!(
                "{}:{}:{} {} ({})",
                place.file,
                place.line,
                place.column,
                place.to_text,
                reason_words(&place.reason)
            )
        })
        .collect();
    let more = if places.len() > 5 {
        format!(", and {} more", places.len() - 5)
    } else {
        String::new()
    };
    let noun = if places.iter().all(|place| place.call_site) {
        "call site"
    } else {
        "place"
    };
    let plural = if places.len() == 1 { "" } else { "s" };
    let detail = format!(
        "{provider} {verb} {} {noun}{plural} that may reach the target ({}) at step {}, {label}: {}{more}; the count is only a lower bound",
        places.len(),
        reasons.join(", "),
        index + 1,
        shown.join(", ")
    );
    Some(EngineLimit {
        location: Some(location(&first.file, first.line, first.column)),
        ..limit(provider, "unresolved-call", detail)
    })
}

/// One limit per provider for the call sites it refused.
pub(in crate::query) fn refused_limit(
    store: &Store<'_>,
    provider: &str,
    index: usize,
    label: &str,
    relations: &[&EngineRelation],
) -> Option<EngineLimit> {
    let refused = relations
        .iter()
        .filter(|r| r.provider == provider)
        .filter_map(|&r| relation_reason(r).map(|reason| (r, reason.to_string())));
    let places = collect_places(store, refused);
    may_reach_limit(provider, index, label, "refused", &places)
}
