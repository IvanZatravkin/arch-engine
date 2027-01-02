//! Named gaps where `usingFiles` may undercount open Rust names.

use std::collections::{BTreeSet, HashMap, HashSet};

use arch_engine_types::EngineEntity;
use arch_engine_types::graph::ProviderOutput;

use super::rust_signals::{Reexport, RustGapContext, collect_signals};
use super::rust_text::plain;
use super::{EXPORT_INDEX, attr_str, gap, is_rust_provider};

const SAMPLE_LIMIT: usize = 5;

/// Returns the ids of declarations whose count is not exact. A count is exact only if
/// no uncounted file writes the export's name, whatever the name was read to mean there.
pub(super) fn emit_rust_gaps(
    cx: &RustGapContext<'_>,
    output: &mut ProviderOutput,
) -> HashSet<String> {
    let mut lower_bound = HashSet::new();
    let signals = collect_signals(cx);
    let rust = || cx.exported.iter().filter(|e| is_rust_provider(&e.provider));
    let mut report = |decl: &EngineEntity, detail: String| {
        lower_bound.insert(decl.id.clone());
        let owner = Some(decl.location.file.as_str());
        gap(output, &[EXPORT_INDEX], owner, Some(&decl.id), detail);
    };
    let mut twins: HashMap<_, usize> = HashMap::new();
    for decl in rust() {
        *twins.entry(place_and_name(decl)).or_default() += 1;
    }
    for decl in rust() {
        let Some(name) = decl.name.as_deref().map(plain).filter(|n| !n.is_empty()) else {
            continue;
        };
        let owner = decl.location.file.as_str();
        let counted = cx.users.get(decl.id.as_str());
        let in_scope = files_in_scope(
            owner,
            name,
            &signals.rev_reexports,
            cx.explicit_importers.get(decl.id.as_str()),
        );
        let visible_names = cx.text.names_of(name);
        // Users are found by file and name, which two exports of one file may share.
        let has_twin = twins[&place_and_name(decl)] > 1;
        let known = |file: &str| {
            file == owner || (!has_twin && counted.is_some_and(|files| files.contains(file)))
        };
        let names = visible_names.iter();
        let mut suspects: BTreeSet<&str> = names
            .flat_map(|name| cx.text.files_with(name, is_module(decl)))
            .filter(|file| !known(file) || cx.text.may_pass_on_by_macro(file))
            .collect();
        if decl.subkind.as_deref() == Some("interface") {
            let globs = cx.globs.iter().filter(|(_, from)| in_scope.contains(from));
            let calling = cx.text.files_calling_methods_of(decl).into_iter();
            let unnamed = calling.chain(globs.map(|(file, _)| *file));
            suspects.extend(unnamed.filter(|file| !known(file)));
        }
        if is_module(decl) {
            suspects.extend(cx.text.files_below(name).filter(|file| !known(file)));
        }
        let keys = visible_names.iter().chain(&in_scope);
        for &(file, definition) in keys.filter_map(|key| signals.possible.get(key)).flatten() {
            if definition || !known(file) {
                suspects.insert(file);
            }
        }
        let count = counted.map_or(0, HashSet::len);
        if let Some(attribute) = attr_str(&decl.attrs, "calledFromOutside") {
            let detail = format!(
                "usingFiles for {name} is a lower bound ({count} counted): {owner} exports it to code outside Rust ({attribute})."
            );
            report(decl, detail);
        }
        if decl.subkind.as_deref() == Some("enum") {
            let names = visible_names.iter();
            let files: BTreeSet<&str> = names.flat_map(|n| cx.text.files_passing_on(n)).collect();
            if !files.is_empty() {
                let sample = format_sample(&files);
                let detail = format!(
                    "usingFiles for {name} is a lower bound ({count} counted): its variants are passed on with `*` in {sample}, and a file that uses one need not name {name}."
                );
                report(decl, detail);
            }
        }
        if !suspects.is_empty() {
            let (files, they) = match suspects.len() {
                1 => ("file", "contains"),
                _ => ("files", "contain"),
            };
            let (found, sample) = (suspects.len(), format_sample(&suspects));
            let detail = if has_twin {
                format!(
                    "usingFiles for {name} ({count} counted) may be too low or too high: {owner} exports the name twice, and {found} {files} {they} it: {sample}."
                )
            } else {
                format!(
                    "usingFiles for {name} is a lower bound ({count} counted); {found} more {files} {they} the name of {owner}'s export or may use it without the name: {sample}."
                )
            };
            report(decl, detail);
        }
    }
    lower_bound
}

/// A module and another item of one name are told apart.
fn place_and_name(decl: &EngineEntity) -> (&str, &str, bool) {
    let name = decl.name.as_deref().map(plain).unwrap_or_default();
    (decl.location.file.as_str(), name, is_module(decl))
}

fn is_module(decl: &EngineEntity) -> bool {
    decl.subkind.as_deref() == Some("namespace")
}

/// The files that export the declaration or import it.
fn files_in_scope<'a>(
    owner: &'a str,
    name: &'a str,
    rev_reexports: &HashMap<&'a str, Vec<(&'a str, &'a Reexport)>>,
    explicit: Option<&HashSet<&'a str>>,
) -> HashSet<&'a str> {
    let mut files = HashSet::from([owner]);
    let mut visited = HashSet::new();
    let mut stack = vec![(owner, name)];
    while let Some((file, sym)) = stack.pop() {
        if !visited.insert((file, sym)) {
            continue;
        }
        let Some(entries) = rev_reexports.get(file) else {
            continue;
        };
        for &(barrel, r) in entries {
            let exposed = match (r.name.as_deref(), r.alias.as_deref()) {
                (Some(orig), Some(alias)) if orig == sym => alias,
                (Some(orig), None) if orig == sym => orig,
                (None, None) => sym,
                _ => continue,
            };
            files.insert(barrel);
            stack.push((barrel, exposed));
        }
    }
    if let Some(importers) = explicit {
        files.extend(importers.iter().copied());
    }
    files
}

pub(super) fn format_sample(files: &BTreeSet<&str>) -> String {
    let items: Vec<&str> = files.iter().copied().take(SAMPLE_LIMIT).collect();
    if files.len() > SAMPLE_LIMIT {
        format!(
            "{}, and {} more",
            items.join(", "),
            files.len() - SAMPLE_LIMIT
        )
    } else {
        items.join(", ")
    }
}
