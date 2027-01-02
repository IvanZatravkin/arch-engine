//! Limits for an asked function whose callers the relations cannot list in full: calls that go
//! through a trait method, and language constructs that call one without a call in the text.

use std::collections::HashSet;

use arch_engine_engine::graph::limits::limit;
use arch_engine_types::{EngineEntity, EngineLimit, EngineRelation};
use indexmap::IndexSet;
use serde_json::Value;

use super::super::rust_names::attr;
use super::super::store::{Item, Store};
use super::first_five;
use super::refused::{collect_places, may_reach_limit};

/// At most three limits per provider, however many functions are asked about.
// @topic query-engine-evaluation
pub(in crate::query) fn trait_reach_limits(
    store: &Store<'_>,
    eligible: &[String],
    index: usize,
    label: &str,
    input: &[Item<'_>],
) -> Vec<EngineLimit> {
    let asked: HashSet<&str> = input.iter().map(|item| item.id.as_str()).collect();
    let step = Step { index, label };
    eligible
        .iter()
        .flat_map(|provider| {
            let items: Vec<&Item<'_>> = input
                .iter()
                .filter(|item| item.provider == *provider)
                .collect();
            [
                via_trait_limit(store, provider, &step, &items, &asked),
                language_limit(store, provider, &step, &items),
                outside_limit(provider, &items),
            ]
        })
        .flatten()
        .collect()
}

/// JavaScript or C may call a function that Rust exports to it, and its code is not read for that.
fn outside_limit(provider: &str, items: &[&Item<'_>]) -> Option<EngineLimit> {
    let exported = items.iter().filter_map(|item| {
        let attribute = attr(&item.attrs, "calledFromOutside")?;
        Some(format!("{} ({attribute})", name_of(item)))
    });
    let exported: Vec<String> = exported.collect();
    let first = exported.first()?;
    let detail = match exported.len() {
        1 => format!("{first} may be called from outside Rust; such calls are not listed"),
        all => format!(
            "{all} of the functions may be called from outside Rust, and such calls are not listed: {}",
            first_five(exported.into_iter())
        ),
    };
    Some(limit(provider, "unresolved-call", detail))
}

struct Step<'a> {
    index: usize,
    label: &'a str,
}

/// Whether the limit of `via_trait_limit` names this call for one of the asked functions.
pub(super) fn is_call_through_trait(
    store: &Store<'_>,
    call: &EngineRelation,
    asked: &HashSet<&str>,
) -> bool {
    via_trait(call)
        && call.to.as_deref().is_some_and(|method| {
            let implementations = store.incoming(method, &["overrides"]);
            implementations
                .iter()
                .any(|found| asked.contains(found.from.as_str()))
        })
}

/// Calls to a trait's method may reach the asked implementation. They are callers in the answer
/// already when the trait's method is asked about too.
fn via_trait_limit(
    store: &Store<'_>,
    provider: &str,
    step: &Step<'_>,
    items: &[&Item<'_>],
    asked: &HashSet<&str>,
) -> Option<EngineLimit> {
    let methods: IndexSet<&str> = items
        .iter()
        .flat_map(|item| store.outgoing(&item.id, &["overrides"]))
        .filter_map(|relation| relation.to.as_deref())
        .filter(|method| !asked.contains(method))
        .collect();
    let calls = methods
        .into_iter()
        .flat_map(|method| store.incoming(method, &["calls"]))
        .filter(|call| call.resolved && via_trait(call))
        .map(|call| (call, "via trait".to_string()));
    let places = collect_places(store, calls);
    may_reach_limit(provider, step.index, step.label, "found", &places)
}

fn via_trait(relation: &EngineRelation) -> bool {
    relation
        .attrs
        .as_ref()
        .and_then(|attrs| attrs.get("via"))
        .and_then(Value::as_str)
        == Some("trait")
}

pub(super) fn name_of(entity: &EngineEntity) -> String {
    let name = entity.qualified_name.as_ref().or(entity.name.as_ref());
    name.unwrap_or(&entity.id).clone()
}

/// Language constructs run methods of traits from outside with no call in the text.
fn language_limit(
    store: &Store<'_>,
    provider: &str,
    step: &Step<'_>,
    items: &[&Item<'_>],
) -> Option<EngineLimit> {
    let run: Vec<(&Item<'_>, &EngineRelation)> = items
        .iter()
        .flat_map(|item| {
            let found = store.outgoing(&item.id, &["overrides"]);
            found.into_iter().map(move |relation| (*item, relation))
        })
        .filter(|(_, relation)| relation.to.is_none() && relation.external == Some(true))
        .collect();
    let (first, _) = run.first()?;
    let methods: IndexSet<String> = run.iter().map(|(item, _)| name_of(item)).collect();
    let constructs: IndexSet<String> = run
        .iter()
        .map(|(_, relation)| construct_words(relation.to_text.as_deref().unwrap_or_default()))
        .collect();
    let detail = format!(
        "{provider} may run {} through {}, which makes no call in the text, so the callers listed may be incomplete (step {}, {})",
        first_five(methods.into_iter()),
        first_five(constructs.into_iter()),
        step.index + 1,
        step.label
    );
    Some(EngineLimit {
        location: Some(first.location.clone()),
        ..limit(provider, "unresolved-call", detail)
    })
}

/// What the language does when it calls a trait method, named in everyday words where known.
fn construct_words(to_text: &str) -> String {
    let trait_name = to_text.rsplit("::").nth(1).unwrap_or(to_text);
    known_construct(trait_name)
        .or_else(|| operator_symbol(trait_name))
        .unwrap_or_else(|| format!("the trait {trait_name}"))
}

fn known_construct(trait_name: &str) -> Option<String> {
    let words = match trait_name {
        "PartialEq" => "`==` and `!=`",
        "PartialOrd" | "Ord" => "`<`, `>` and sorting",
        "Display" => "`{}` in format strings",
        "Debug" => "`{:?}` in format strings",
        "Iterator" | "IntoIterator" => "`for` loops",
        "Drop" => "the end of a scope",
        "Index" | "IndexMut" => "`[]`",
        "Deref" | "DerefMut" => "`*x` and method calls",
        "From" => "`?` and `.into()`",
        _ => return None,
    };
    Some(words.to_string())
}

/// The symbol of an `std::ops` trait; its `Assign` form takes the same symbol followed by `=`.
fn operator_symbol(trait_name: &str) -> Option<String> {
    let (base, assign) = match trait_name.strip_suffix("Assign") {
        Some(base) => (base, "="),
        None => (trait_name, ""),
    };
    let symbol = match base {
        "Add" => "+",
        "Sub" | "Neg" => "-",
        "Mul" => "*",
        "Div" => "/",
        "Rem" => "%",
        "BitAnd" => "&",
        "BitOr" => "|",
        "BitXor" => "^",
        "Shl" => "<<",
        "Shr" => ">>",
        "Not" => "!",
        _ => return None,
    };
    Some(format!("`{symbol}{assign}`"))
}
