//! Gap reporting and reserved dimension filtering for `code-tags`.

use std::collections::{BTreeMap, BTreeSet};

use arch_engine_types::graph::ProviderOutput;
use arch_engine_types::languages::language_for_path;

use super::lex::{self, TagLanguage};
use super::python::PythonComments;
use super::{ALL_FAMILIES, Capture, gap};
use crate::gap_in;

/// Summary attribute keys that custom tag dimensions must never overwrite.
pub const RESERVED_TAG_DIMENSIONS: &[&str] = &[
    "features",
    "topics",
    "fileFeatures",
    "fileTopics",
    "tagCount",
    "taggedDeclarations",
    "language",
    "joinKey",
];

pub(super) fn filter_reserved_dimensions(
    raw: Option<&[String]>,
    output: &mut ProviderOutput,
) -> Option<Vec<String>> {
    raw.map(|dims| {
        dims.iter()
            .filter(|dim| {
                if RESERVED_TAG_DIMENSIONS.contains(&dim.as_str()) {
                    let detail = format!(
                        "Ignored reserved tag dimension '{dim}'; summary attribute names cannot be overridden."
                    );
                    gap(output, ALL_FAMILIES, None, None, detail);
                    false
                } else {
                    true
                }
            })
            .cloned()
            .collect()
    })
}

pub(super) fn report_uncaptured_sources(
    capture: &Capture<'_>,
    python: &PythonComments<'_>,
    output: &mut ProviderOutput,
) {
    for entry in &capture.head.uncaptured {
        let what = if entry.kind == "directory" {
            "folder"
        } else if lex::language_for_path(&entry.path)
            .is_some_and(|language| !python.leaves_out(language, &entry.path))
        {
            "source file"
        } else {
            continue;
        };
        if entry.reason != "dependency-or-vcs-directory" {
            let detail = format!(
                "Uncaptured {what} {} ({}); code tags were not read.",
                entry.path, entry.reason
            );
            gap(output, ALL_FAMILIES, Some(&entry.path), None, detail);
        }
    }
}

/// The languages with code whose comments are not read. Data files carry no tags.
pub(super) fn report_other_languages(capture: &Capture<'_>, output: &mut ProviderOutput) {
    let mut files: BTreeMap<&str, Vec<String>> = BTreeMap::new();
    for file in capture.head.files.keys() {
        if let Some(entry) = language_for_path(file)
            && !entry.declaration_only()
            && lex::language_for_path(file).is_none()
        {
            files
                .entry(entry.display_name)
                .or_default()
                .push(file.clone());
        }
    }
    for (language, files) in files {
        let detail = format!(
            "Code tags in {language} files are not read: {}.",
            files.len()
        );
        gap_in(output, ALL_FAMILIES, Some(files), None, detail);
    }
}

pub(super) fn report_missing_providers(
    capture: &Capture<'_>,
    seen: &BTreeSet<TagLanguage>,
    output: &mut ProviderOutput,
) {
    for &language in seen {
        let has_declarations = capture
            .code
            .iter()
            .any(|p| language.is_read_by(p) && p.collected.contains("declaration"));
        if !has_declarations {
            let name = language.as_str();
            let detail = format!(
                "{name} declarations were not collected; code tags in {name} files could not attach."
            );
            gap(output, ALL_FAMILIES, None, None, detail);
        }
    }
}

fn affects_tag_targets(p: &ProviderOutput, idx: usize) -> bool {
    let Some(fams) = p.limit_families.get(&idx) else {
        return true;
    };
    fams.is_empty()
        || fams
            .iter()
            .any(|f| matches!(f.as_str(), "declaration" | "module" | "member"))
}

pub(super) fn report_provider_limits(
    capture: &Capture<'_>,
    seen: &BTreeSet<TagLanguage>,
    output: &mut ProviderOutput,
) {
    for p in capture.code {
        let was_seen = seen.iter().any(|&language| language.is_read_by(p));
        for (idx, lim) in p.limits.iter().enumerate() {
            let relevant = lim.kind == "parse-error"
                || (lim.kind == "not-collected" && affects_tag_targets(p, idx));
            if !relevant {
                continue;
            }
            let file = lim
                .location
                .as_ref()
                .map(|l| l.file.as_str())
                .filter(|f| !f.is_empty());
            if let Some(file) = file {
                if capture.head.files.contains_key(file) && lex::language_for_path(file).is_some() {
                    let detail = format!(
                        "{} provider {} for {file}: {}",
                        p.provider, lim.kind, lim.detail
                    );
                    gap(output, ALL_FAMILIES, Some(file), None, detail);
                }
            } else if was_seen {
                let detail = format!("{} provider {}: {}", p.provider, lim.kind, lim.detail);
                gap(output, ALL_FAMILIES, None, None, detail);
            }
        }
    }
}
