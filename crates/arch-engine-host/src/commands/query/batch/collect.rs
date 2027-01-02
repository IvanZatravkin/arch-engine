//! The code a batch reads, as narrow as its plan allows.

use arch_engine_collect::providers::rust_modules_output;
use arch_engine_types::EngineSnapshot;
use arch_engine_types::graph::{ProviderOutput, ValueQuery, ValueRequest};

use super::ViewGroup;
use super::plan::PlanDecision;
use crate::query::{enabled_parsers, read_code};
use crate::readings::Reading;

/// A plan that reads no code, or only some Rust files, has no saved reading.
pub(super) fn code(
    snapshot: &EngineSnapshot,
    project: Option<&str>,
    groups: &[ViewGroup],
    decision: &PlanDecision,
) -> (Vec<ProviderOutput>, Option<Reading>) {
    if !groups.iter().any(|group| group.code) {
        return (Vec::new(), None);
    }
    if !decision.rust_paths.is_empty() {
        let code = rust_modules_output(snapshot, &decision.rust_paths, &enabled_parsers());
        return (code, None);
    }
    let (code, reading) = read_code(snapshot, project, decision.plan, value_requests(groups));
    (code, Some(reading))
}

fn value_requests(groups: &[ViewGroup]) -> Vec<ValueRequest> {
    let mut values: Vec<_> = groups
        .iter()
        .flat_map(|g| g.plan.values.iter().cloned())
        .collect();
    if groups
        .iter()
        .any(|g| g.plan.external_jsx || g.demand.requests_kind("external-jsx"))
    {
        values.push(ValueRequest {
            query: ValueQuery::ExternalJsx,
            globs: None,
        });
    }
    values
}
