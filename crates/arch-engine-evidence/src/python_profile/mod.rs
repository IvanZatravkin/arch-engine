//! Samples of a Python profile, counted for the function of each innermost frame.

mod raw;
mod speedscope;
#[cfg(test)]
mod tests;

use std::collections::BTreeMap;

use arch_engine_facts::connectors::exports::{Functions, checked_root, normalize_path, strip_root};
use arch_engine_types::EngineEntity;
use arch_engine_types::graph::ProviderOutput;
use arch_engine_types::graph::attach::{Family, JoinKey};
use serde_json::json;

use super::{Capture, Needs, Source, gap};

const ROWS: Family = Family {
    kind: "python-profile-by-function",
    provider: "python-profile",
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
    families: &[ROWS],
    collect,
};

fn collect(capture: &Capture<'_>) -> Result<Option<ProviderOutput>, String> {
    let Some(extra) = capture.inputs.extra else {
        return Ok(None);
    };
    let Some(input) = extra.args.python_profile.as_ref() else {
        return Ok(None);
    };
    if !capture.requests(&ROWS) {
        return Ok(None);
    }
    let mut output = ProviderOutput {
        provider: ROWS.provider.into(),
        ..Default::default()
    };
    extra.host.require_commit("Python profile")?;
    let functions = Functions::of(capture.code, "python");
    let counts =
        checked_root(capture.head.revision.as_deref(), input, "Python profile").and_then(|root| {
            let failed = |error| format!("Python profile {}: {error}", input.path);
            let text = extra.host.measured_text(&input.path).map_err(failed)?;
            let read = if text.trim_start().starts_with('{') {
                speedscope::read
            } else {
                raw::read
            };
            read(&text, &root, &functions).map_err(failed)
        });
    let counts = match counts {
        Ok(counts) => counts,
        Err(detail) => {
            gap(&mut output, &[ROWS], None, None, detail);
            return Ok(Some(output));
        }
    };
    output.collected.insert(ROWS.kind.into());
    for (entity, samples) in counts.functions.values() {
        output.entities.push(EngineEntity {
            id: format!("{}:{}", ROWS.kind, entity.id),
            provider: ROWS.provider.into(),
            kind: "extension".into(),
            subkind: Some(ROWS.kind.into()),
            name: entity.name.clone(),
            qualified_name: entity.qualified_name.clone(),
            exported: None,
            location: entity.location.clone(),
            certainty: "measured".into(),
            text: None,
            attrs: Some(json!({
                "joinKey": entity.id,
                "samples": samples,
                "totalSamples": counts.total,
                "unattributedSamples": counts.unattributed,
            })),
        });
    }
    let mut limits = counts.limits;
    if counts.unattributed > 0 {
        limits.push(format!(
            "{} of {} Python profile samples belong to no one captured function.",
            counts.unattributed, counts.total
        ));
    }
    for detail in limits {
        gap(&mut output, &[ROWS], None, None, detail);
    }
    Ok(Some(output))
}

#[derive(Default)]
pub(super) struct Counts<'a> {
    pub(super) functions: BTreeMap<&'a str, (&'a EngineEntity, u64)>,
    pub(super) total: u64,
    pub(super) unattributed: u64,
    pub(super) limits: Vec<String>,
}

impl<'a> Counts<'a> {
    fn add(&mut self, entity: Option<&'a EngineEntity>, samples: u64) -> Result<(), String> {
        // No part is larger than the total, so only the total can overflow.
        let total = self.total.checked_add(samples);
        self.total = total.ok_or("it has more samples than can be counted.")?;
        match entity {
            Some(entity) => self.functions.entry(&entity.id).or_insert((entity, 0)).1 += samples,
            None => self.unattributed += samples,
        }
        Ok(())
    }
}

pub(super) fn function_at<'a>(
    functions: &Functions<'a>,
    root: &str,
    path: &str,
    line: u32,
    name: &str,
) -> Option<&'a EngineEntity> {
    // A path is absolute, or relative to the repository. No captured file is named by an absolute one.
    let file = strip_root(path, root).or_else(|| normalize_path(path))?;
    functions.around(&file, line, name)
}
