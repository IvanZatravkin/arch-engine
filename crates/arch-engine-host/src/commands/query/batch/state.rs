//! What a batch reports about its head state.

use std::collections::BTreeMap;
use std::path::Path;

use arch_engine_capture::git::{GitState, git_prefix};
use serde::Serialize;

#[derive(Serialize)]
pub(super) struct StateReply {
    kind: &'static str,
    head: Option<String>,
}

impl StateReply {
    pub(super) fn of(state: &GitState) -> Self {
        Self {
            kind: state.kind().as_str(),
            head: state.head_commit().map(str::to_string),
        }
    }
}

/// New path to old path since the commit `base`, both relative to `repo`. A file that came from
/// outside it has no row: its old content was never part of what is read.
pub(super) fn renames(
    state: &GitState,
    repo: &Path,
    base: &str,
) -> Result<BTreeMap<String, String>, String> {
    let renames = state
        .renames_from(base)
        .map_err(|error| error.to_string())?;
    let prefix = git_prefix(repo).map_err(|error| error.to_string())?;
    Ok(renames
        .iter()
        .filter_map(|(new, old)| {
            let new = new.strip_prefix(&prefix)?;
            Some((new.to_string(), old.strip_prefix(&prefix)?.to_string()))
        })
        .collect())
}
