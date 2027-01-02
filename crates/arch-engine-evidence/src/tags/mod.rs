//! Comment-only code tags (`@feature`, `@topic`, and configured dimensions) extracted on request.
//! @feature code-tags-and-map-linking

mod attach;
mod gaps;
mod lex;
mod parse;
mod python;
mod rows;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_extra;
#[cfg(test)]
mod tests_python;

use self::gaps::RESERVED_TAG_DIMENSIONS;
use self::parse::is_valid_tag_dimension;

use std::collections::{BTreeSet, HashSet};

use arch_engine_engine::graph::limits::listed_files;
use arch_engine_types::graph::ProviderOutput;
use arch_engine_types::graph::attach::{Family, JoinKey};

use self::gaps::{
    filter_reserved_dimensions, report_missing_providers, report_other_languages,
    report_provider_limits, report_uncaptured_sources,
};
use self::lex::TagLanguage;
use self::python::PythonComments;
use self::rows::Accumulator;
use super::{Capture, Needs, Source, gap};

pub(super) const CODE_TAG: Family = Family {
    kind: "code-tag",
    provider: "code-tags",
    key: JoinKey::EntityId,
    link_roles: &[],
};

pub(super) const CODE_TAGS_BY_SYMBOL: Family = Family {
    kind: "code-tags-by-symbol",
    provider: "code-tags",
    key: JoinKey::EntityId,
    link_roles: &[],
};

pub(super) const CODE_TAGS_BY_FILE: Family = Family {
    kind: "code-tags-by-file",
    provider: "code-tags",
    key: JoinKey::File,
    link_roles: &[],
};

const ALL_FAMILIES: &[Family] = &[CODE_TAG, CODE_TAGS_BY_SYMBOL, CODE_TAGS_BY_FILE];

pub(super) const NEEDS: Needs = Needs {
    history: false,
    changes: false,
    measurements: false,
    code: true,
    on_request: true,
};

pub(super) const SOURCE: Source = Source {
    families: ALL_FAMILIES,
    collect,
};

// @topic code-tag-registry
/// Dimensions read beside `@feature` and `@topic`.
#[derive(serde::Deserialize)]
#[serde(try_from = "Vec<String>")]
pub struct TagDimensions(pub(super) Vec<String>);

impl TryFrom<Vec<String>> for TagDimensions {
    type Error = String;

    fn try_from(dims: Vec<String>) -> Result<Self, Self::Error> {
        for dim in &dims {
            if RESERVED_TAG_DIMENSIONS.contains(&dim.as_str()) {
                return Err(format!(
                    "Reserved tagDimensions entry {dim:?}; summary attribute names cannot be overridden."
                ));
            }
            if !is_valid_tag_dimension(dim) {
                return Err(format!(
                    "Invalid tagDimensions entry {dim:?}; expected ^[a-z][a-z0-9-]*$."
                ));
            }
        }
        Ok(Self(dims))
    }
}

fn collect(capture: &Capture<'_>) -> Result<Option<ProviderOutput>, String> {
    if capture.head.files.is_empty() && capture.head.uncaptured.is_empty() {
        return Ok(None);
    }
    let mut output = ProviderOutput {
        provider: CODE_TAG.provider.into(),
        ..ProviderOutput::default()
    };
    for family in ALL_FAMILIES {
        output.collected.insert(family.kind.into());
    }
    let filtered_dims = filter_reserved_dimensions(
        capture
            .args()
            .and_then(|args| args.tag_dimensions.as_ref())
            .map(|dims| dims.0.as_slice()),
        &mut output,
    );
    let dims = parse::allowed_dimensions(filtered_dims.as_deref());
    let file_index = attach::build_file_index(capture.code.iter().flat_map(|p| &p.entities));
    let code_ids: HashSet<&str> = capture
        .code
        .iter()
        .flat_map(|p| &p.entities)
        .map(|e| e.id.as_str())
        .collect();
    let known_files: HashSet<&str> = listed_files(capture.head).into_iter().collect();

    let python = PythonComments::of(capture.code);
    report_uncaptured_sources(capture, &python, &mut output);
    report_other_languages(capture, &mut output);

    let mut seen = BTreeSet::new();
    let mut acc = Accumulator::new(code_ids, known_files, output);

    for (file, source) in &capture.head.files {
        let Some(language) = lex::language_for_path(file) else {
            continue;
        };
        if python.leaves_out(language, file) {
            continue;
        }
        seen.insert(language);
        let is_python = language == TagLanguage::Python;
        let has_comment = if is_python {
            source.contains('#')
        } else {
            source.contains("//") || source.contains("/*")
        };
        if !source.contains('@') || !has_comment {
            continue;
        }
        let lexed = if is_python {
            python.lex(file, source)
        } else {
            lex::lex_file_for(file, language, source, Vec::new())
        };
        let lexed = match lexed {
            Ok(lexed) => lexed,
            Err(detail) => {
                gap(&mut acc.output, ALL_FAMILIES, Some(file), None, detail);
                continue;
            }
        };
        let mut parsed_tags = Vec::new();
        for block in &lexed.blocks {
            let parsed = parse::parse_block(block, lexed.language, &dims);
            for err in parsed.errors {
                let detail = format!(
                    "Malformed @{} tag at {file}:{}: {}",
                    err.dimension, err.tag_line, err.detail
                );
                gap(&mut acc.output, ALL_FAMILIES, Some(file), None, detail);
            }
            parsed_tags.extend(parsed.tags);
        }
        if parsed_tags.is_empty() {
            continue;
        }
        let attached = attach::attach_tags(
            file,
            source,
            &lexed,
            parsed_tags,
            file_index.get(file.as_str()),
        );
        for (_, detail) in attached.unattached_details {
            gap(&mut acc.output, ALL_FAMILIES, Some(file), None, detail);
        }
        acc.record_file(file, lexed.language.as_str(), attached.attached);
    }

    report_missing_providers(capture, &seen, &mut acc.output);
    report_provider_limits(capture, &seen, &mut acc.output);
    Ok(Some(acc.finish()))
}
