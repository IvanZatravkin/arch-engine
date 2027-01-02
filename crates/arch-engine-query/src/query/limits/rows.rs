//! Limits about single rows of a data source: whose they are, and how an answer without those rows
//! carries them.

use std::collections::{HashMap, HashSet};

use arch_engine_engine::graph::limits::limit;
use arch_engine_types::EngineLimit;
use arch_engine_types::graph::LimitScope;
use indexmap::IndexMap;

use super::super::store::{Item, Store, row_keys};
use super::{first_five, matches_family};

/// Up to this many limits about rows that a later step left out stay as they are.
const IN_FULL: usize = 5;

/// Each thing that the limit is about has a row of the asked families, and none is selected. What
/// has no row may be missing because of the limit, so such a limit belongs to every answer.
pub(super) fn is_about_other_rows(
    store: &Store<'_>,
    provider: &str,
    scope: Option<&LimitScope>,
    asked: &[String],
    selected: &HashSet<&str>,
) -> bool {
    let Some((scope, subjects)) = scope.and_then(|s| Some((s, s.subjects.as_ref()?))) else {
        return false;
    };
    let wanted = |kind: &&String| asked.iter().any(|family| matches_family(kind, family));
    let kinds: Vec<&String> = scope.families.iter().filter(wanted).collect();
    subjects.iter().all(|id| {
        !selected.contains(id.as_str())
            && kinds.iter().all(|kind| store.has_row(provider, kind, id))
    })
}

// @topic query-engine-evaluation
/// Puts the limits about rows that a later step left out into one per source. That step may have
/// judged by the value the limit doubts, so they never go away; an empty answer keeps each.
pub(in crate::query) fn shorten(
    store: &Store<'_>,
    limits: Vec<EngineLimit>,
    items: &[Item<'_>],
) -> Vec<EngineLimit> {
    if items.is_empty() || limits.len() <= IN_FULL {
        return limits;
    }
    let shown: HashSet<&str> = items.iter().flat_map(|item| row_keys(item)).collect();
    let engine = store.engine();
    let mut subjects: HashMap<String, Vec<&str>> = HashMap::new();
    let key_of = |limit: &EngineLimit| format!("{}\0{}", limit.provider, limit.detail);
    for (index, limit) in engine.read_limits(None).enumerate() {
        let Some(scope) = engine.limit_scope(index) else {
            continue;
        };
        for id in scope.subjects.iter().flatten() {
            let has_row = |kind: &String| store.has_row(&limit.provider, kind, id);
            if scope.families.iter().any(has_row) {
                subjects.entry(key_of(limit)).or_default().push(id);
            }
        }
    }
    let mut kept = Vec::new();
    let mut left_out: IndexMap<(String, String), Vec<(EngineLimit, &str)>> = IndexMap::new();
    for limit in limits {
        let about = subjects.get(&key_of(&limit));
        match about.filter(|ids| !ids.iter().any(|id| shown.contains(id))) {
            Some(ids) => {
                let key = (limit.provider.clone(), limit.kind.clone());
                left_out.entry(key).or_default().push((limit, ids[0]));
            }
            None => kept.push(limit),
        }
    }
    for ((provider, kind), group) in left_out {
        if group.len() <= IN_FULL {
            kept.extend(group.into_iter().map(|(limit, _)| limit));
            continue;
        }
        let name = |id: &str| {
            let named = store.get(id).and_then(|entity| entity.name.clone());
            named.unwrap_or_else(|| id.to_string())
        };
        let detail = format!(
            "{} limits are about rows that a later step left out, perhaps wrongly: {}. The first: {}",
            group.len(),
            first_five(group.iter().map(|(_, id)| name(id))),
            group[0].0.detail
        );
        kept.push(limit(&provider, &kind, detail));
    }
    kept
}
