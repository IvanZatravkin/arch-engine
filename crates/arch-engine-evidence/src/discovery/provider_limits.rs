//! What may hide users of every export of a language, and what its list of exports may lack.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use arch_engine_types::EngineLimit;
use arch_engine_types::graph::{LimitScope, ProviderOutput};
use arch_engine_types::languages::{Collector, language_for_path};
use arch_engine_types::{EngineEntity, EngineSnapshot};

use super::rust_gaps::format_sample;
use super::{EXPORT_INDEX, collector_of, gap, is_index_provider};
use crate::gap_in;

const TS_BLOCKING_LIMITS: [&str; 4] = [
    "parse-error",
    "unresolved-import",
    "uncaptured",
    "not-collected",
];

/// What could not be read of the captured Rust code.
#[derive(Default)]
pub(super) struct RustReading<'a> {
    /// Captured, but with a parse error or in no crate: what the file does is known by names only.
    pub(super) by_name_only: BTreeSet<&'a str>,
    /// A module's file that the capture lacks, or has but not as a Rust file.
    missing: BTreeSet<&'a str>,
}

impl<'a> RustReading<'a> {
    pub(super) fn of(code: &'a [ProviderOutput], head: &EngineSnapshot) -> Self {
        let mut reading = Self::default();
        let limits = limits_of(code, Collector::Rust).filter(|limit| limit.kind == "parse-error");
        for limit in limits {
            let file = limit.location.as_ref().map(|at| at.file.as_str());
            let target = limit.target_file.as_deref().or(file);
            let target = target.unwrap_or("a file that the limit does not name");
            if head.files.contains_key(target) {
                reading.by_name_only.extend(file);
            }
            let named = limit.target_file.is_some();
            if !head.files.contains_key(target) || (named && !is_source(target, Collector::Rust)) {
                reading.missing.insert(target);
            }
        }
        reading
            .by_name_only
            .retain(|file| is_source(file, Collector::Rust));
        reading
    }
}

fn limits_of(code: &[ProviderOutput], collector: Collector) -> impl Iterator<Item = &EngineLimit> {
    code.iter()
        .filter(move |p| {
            p.collected.contains("declaration") && collector_of(&p.provider) == Some(collector)
        })
        .flat_map(|p| &p.limits)
}

fn is_source(path: &str, collector: Collector) -> bool {
    language_for_path(path).is_some_and(|language| language.collector == collector)
}

/// Says what may hide a user of any export of the language; `false` if nothing does.
pub(super) fn report_hidden_users(
    code: &[ProviderOutput],
    head: &EngineSnapshot,
    collector: Collector,
    reading: &RustReading<'_>,
    unresolved_ts_rels: usize,
    output: &mut ProviderOutput,
) -> bool {
    let rust = collector == Collector::Rust;
    let label = if rust { "Rust" } else { "TypeScript" };
    let mut causes = Vec::new();
    // A folder whose files are unknown could hold any.
    let unread = head.uncaptured.iter().filter(|entry| {
        entry.reason != "dependency-or-vcs-directory"
            && (entry.kind == "directory" || is_source(&entry.path, collector))
    });
    let unread: BTreeSet<&str> = unread.map(|entry| entry.path.as_str()).collect();
    if !unread.is_empty() {
        causes.push(format!(
            "{} files or folders that may hold {label} code were not read: {}",
            unread.len(),
            format_sample(&unread)
        ));
    }
    if rust && !reading.missing.is_empty() {
        causes.push(format!(
            "{} files that a Rust `mod` names are not in the capture or not read as Rust: {}",
            reading.missing.len(),
            format_sample(&reading.missing)
        ));
    }
    if !rust {
        let blocking = limits_of(code, collector).filter(|limit| {
            TS_BLOCKING_LIMITS.contains(&limit.kind.as_str()) && !leaves_the_repository(limit)
        });
        let blocking = blocking.count();
        if blocking > 0 {
            causes.push(format!(
                "{label} provider reported {blocking} parse/import limit(s)"
            ));
        }
        if unresolved_ts_rels > 0 {
            causes.push(format!(
                "{label} reported {unresolved_ts_rels} unresolved usage relation(s)"
            ));
        }
    }
    for cause in &causes {
        let detail = format!("usingFiles may be incomplete: {cause}.");
        gap(output, &[EXPORT_INDEX], None, None, detail);
    }
    !causes.is_empty()
}

/// An import that names a package cannot hide a user inside the repository.
fn leaves_the_repository(limit: &EngineLimit) -> bool {
    let reason = limit.import_gap.as_ref().map(|gap| gap.reason.as_str());
    reason.or(limit.reason.as_deref()) == Some("outside-package")
}

/// A file that did not parse may have exports that are not in the list.
pub(super) fn report_missing_exports(reading: &RustReading<'_>, output: &mut ProviderOutput) {
    let files = &reading.by_name_only;
    if !files.is_empty() {
        let detail = format!(
            "Rust exports may be missing from this list: {} with a parse error or in no crate: {}.",
            match files.len() {
                1 => "1 file".to_string(),
                all => format!("{all} files"),
            },
            format_sample(files)
        );
        gap(output, &[EXPORT_INDEX], None, None, detail);
    }
}

/// One limit for all exports of a kind whose users are not counted.
pub(super) fn report_uncounted(
    uncounted: &[&EngineEntity],
    kind: &str,
    output: &mut ProviderOutput,
) {
    if uncounted.is_empty() {
        return;
    }
    let ids: HashSet<&str> = uncounted.iter().map(|decl| decl.id.as_str()).collect();
    let mut subjects: Vec<String> = ids.into_iter().map(Into::into).collect();
    subjects.sort();
    let detail = format!("usingFiles is not counted for {kind}.");
    gap(output, &[EXPORT_INDEX], None, None, detail);
    output.limit_scopes.insert(
        output.limits.len() - 1,
        LimitScope {
            families: vec![EXPORT_INDEX.kind.into()],
            paths: None,
            subjects: Some(subjects),
        },
    );
}

/// The languages with exports that the index does not cover.
pub(super) fn report_other_languages(head: &EngineSnapshot, output: &mut ProviderOutput) {
    let mut files: BTreeMap<&str, Vec<String>> = BTreeMap::new();
    for file in head.files.keys() {
        if let Some(entry) = language_for_path(file)
            && entry.supports_exports()
            && !is_index_provider(entry.id)
        {
            files
                .entry(entry.display_name)
                .or_default()
                .push(file.clone());
        }
    }
    for (language, files) in files {
        let detail = format!(
            "Exports in {language} files are not listed: {}.",
            files.len()
        );
        gap_in(output, &[EXPORT_INDEX], Some(files), None, detail);
    }
}
