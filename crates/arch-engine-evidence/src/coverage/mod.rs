//! Function-level coverage from caller-named llvm-cov, Istanbul/Jest or Python JSON exports.

use std::collections::HashSet;

pub(super) use arch_engine_facts::connectors::exports::CoverageInput;
use arch_engine_facts::connectors::exports::{checked_root, normalize_path, strip_root};
use arch_engine_types::graph::ProviderOutput;
use arch_engine_types::graph::attach::{Family, JoinKey};
use arch_engine_types::languages::Language;
use arch_engine_types::{EngineEntity, EngineLocation};
use indexmap::IndexMap;
use serde_json::{Value, json};

use super::{Capture, Extra, Needs, Source, explain_empty, function_entity, gap};

mod contexts;
mod jest;
mod llvm;
mod llvm_match;
mod python;
#[cfg(test)]
mod python_tests;

const LLVM: Family = Family {
    kind: "llvm-by-function",
    provider: "coverage",
    key: JoinKey::EntityId,
    link_roles: &[],
};
const JEST: Family = Family {
    kind: "jest-by-function",
    provider: "coverage",
    key: JoinKey::EntityId,
    link_roles: &[],
};

const PYTHON: Family = Family {
    kind: "python-coverage-by-function",
    provider: "coverage",
    key: JoinKey::EntityId,
    link_roles: &[],
};
const PYTHON_TESTS: Family = Family {
    kind: "python-tests-by-function",
    provider: "coverage",
    key: JoinKey::EntityId,
    link_roles: &[],
};

pub(super) const NEEDS: Needs = Needs {
    history: false,
    changes: false,
    measurements: false,
    code: true,
    on_request: true,
};
pub(super) const SOURCE: Source = Source {
    families: &[LLVM, JEST, PYTHON, PYTHON_TESTS],
    collect,
};

enum Slot<'a> {
    Hit(&'a EngineEntity, u64),
    Ambiguous,
    Invalid,
}
enum Match<'a> {
    None,
    One(&'a EngineEntity),
    Ambiguous,
}
type EndKey<'a> = (&'a str, (u32, u32));
type EndEntry<'a> = (bool, Option<&'a EngineEntity>);

type CollectExport = fn(&Capture<'_>, &CoverageInput, &Value, &str, &mut ProviderOutput);

fn collect(capture: &Capture<'_>) -> Result<Option<ProviderOutput>, String> {
    let Some(Extra { args, host }) = capture.inputs.extra else {
        return Ok(None);
    };
    let exports: [(Family, _, CollectExport); 2] = [
        (LLVM, &args.llvm_cov, llvm::collect_llvm),
        (JEST, &args.jest, jest::collect_jest),
    ];
    let mut output = ProviderOutput {
        provider: LLVM.provider.into(),
        ..ProviderOutput::default()
    };
    let mut supplied = false;
    for (family, input, collect_export) in exports {
        let Some(input) = input.as_ref().filter(|_| capture.requests(&family)) else {
            continue;
        };
        supplied = true;
        host.require_commit("coverage")?;
        let ready = host
            .measured_json(&input.path)
            .map_err(|error| {
                format!(
                    "Failed to load {} from {}: {error}",
                    family.kind, input.path
                )
            })
            .and_then(|json| {
                Ok((
                    json,
                    checked_root(capture.head.revision.as_deref(), input, family.kind)?,
                ))
            });
        match ready {
            Ok((json, root)) => collect_export(capture, input, &json, &root, &mut output),
            Err(detail) => cov_gap(&mut output, family, None, None, detail),
        }
    }
    if let Some(input) = &args.python_coverage
        && (capture.requests(&PYTHON) || capture.requests(&PYTHON_TESTS))
    {
        host.require_commit("coverage")?;
        supplied = true;
        python::collect(capture, input, &mut output);
    }
    for (family, language) in [
        (LLVM, Language::Rust),
        (JEST, Language::TypeScript),
        (PYTHON, Language::Python),
        (PYTHON_TESTS, Language::Python),
    ] {
        explain_empty(capture, family, language, &mut output);
    }
    Ok(supplied.then_some(output))
}

fn cov_gap(
    out: &mut ProviderOutput,
    family: Family,
    path: Option<&str>,
    subject: Option<&str>,
    detail: String,
) {
    gap(out, &[family], path, subject, detail);
}

fn resolve_path(
    capture: &Capture<'_>,
    root: &str,
    raw: &str,
    family: Family,
    out: &mut ProviderOutput,
    seen: &mut HashSet<String>,
) -> Option<String> {
    let Some(rel) = strip_root(raw, root) else {
        if seen.insert(raw.to_string()) {
            cov_gap(
                out,
                family,
                None,
                None,
                format!("Coverage path {raw} is outside root {root}."),
            );
        }
        return None;
    };
    if !capture.head.files.contains_key(&rel) {
        if seen.insert(rel.clone()) {
            cov_gap(
                out,
                family,
                Some(&rel),
                None,
                format!("Coverage path {rel} is not in captured sources."),
            );
        }
        return None;
    }
    Some(rel)
}

fn record_slot<'a>(
    measured: &mut IndexMap<&'a str, Slot<'a>>,
    entity: &'a EngineEntity,
    count: Option<u64>,
) {
    match (measured.get_mut(entity.id.as_str()), count) {
        (Some(slot), Some(_)) => *slot = Slot::Ambiguous,
        (Some(slot), None) => *slot = Slot::Invalid,
        (None, Some(hits)) => {
            measured.insert(entity.id.as_str(), Slot::Hit(entity, hits));
        }
        (None, None) => {
            measured.insert(entity.id.as_str(), Slot::Invalid);
        }
    }
}

fn emit_measurements(out: &mut ProviderOutput, family: Family, measured: IndexMap<&str, Slot<'_>>) {
    for (id, slot) in measured {
        match slot {
            Slot::Hit(entity, hits) => out.entities.push(EngineEntity {
                id: format!("{}:{}", family.kind, entity.id),
                provider: family.provider.into(),
                kind: "extension".into(),
                subkind: Some(family.kind.into()),
                name: entity.name.clone(),
                qualified_name: entity.qualified_name.clone(),
                exported: None,
                location: entity.location.clone(),
                certainty: "measured".into(),
                text: None,
                attrs: Some(json!({"joinKey": entity.id, "hits": hits})),
            }),
            Slot::Ambiguous => cov_gap(
                out,
                family,
                None,
                Some(id),
                format!("Ambiguous {} count for {id}.", family.kind),
            ),
            Slot::Invalid => {}
        }
    }
}

#[cfg(test)]
mod tests;
