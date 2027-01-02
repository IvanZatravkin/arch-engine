use std::collections::BTreeMap;
use std::path::Path;

use arch_engine_capture::git::{GitState, git_top_level, renamed_paths};
use arch_engine_collect::hunks::hunks_between;
use arch_engine_evidence::ChangedFile;
use arch_engine_facts::js::js_cmp;
use arch_engine_types::Snapshot;

use super::{git_error, git_prefix};

// @topic [git-revision-capture, line-diffing]
/// The changed lines of one file. A file that is gone, or has no readable base without being
/// `added`, is changed as a whole.
pub fn changed_file(
    path: &str,
    before: Option<&String>,
    after: Option<&String>,
    added: bool,
) -> ChangedFile {
    let mut change = ChangedFile {
        path: path.to_owned(),
        added: Vec::new(),
        deletion_points: Vec::new(),
        coarse: after.is_none() || (before.is_none() && !added),
    };
    if change.coarse {
        return change;
    }
    let diff = hunks_between(before.map(String::as_str), after.map(String::as_str));
    change.coarse = diff.coarse;
    for hunk in diff.hunks {
        if hunk.added.is_empty() {
            change.deletion_points.push(hunk.new[0]);
        } else {
            change.added.extend(hunk.added);
        }
    }
    change
}

// @topic [git-revision-capture, line-diffing]
/// Changes between two commits.
pub fn git_changes(
    repo: &Path,
    base: &Snapshot,
    head: &Snapshot,
) -> Result<Vec<ChangedFile>, String> {
    let prefix = git_prefix(repo)?;
    // Keep rename keys checkout-relative even when Git has diff.relative enabled.
    let root = if prefix.is_empty() {
        repo.to_path_buf()
    } else {
        git_top_level(repo).ok_or("Cannot locate the Git checkout for changed files.")?
    };
    let renames = renamed_paths(
        &root,
        base.revision.as_deref().expect("Git revision"),
        head.revision.as_deref().expect("Git revision"),
    )
    .map_err(git_error)?;
    changes_between(repo, base, head, &renames)
}

// @topic [git-revision-capture, line-diffing]
/// Changes from a commit `base` to the `state` read as `head`, renames taken from the state.
pub fn git_changes_from_state(
    repo: &Path,
    state: &GitState,
    base: &Snapshot,
    head: &Snapshot,
) -> Result<Vec<ChangedFile>, String> {
    let renames = state
        .renames_from(base.revision.as_deref().expect("Git revision"))
        .map_err(git_error)?;
    changes_between(repo, base, head, &renames)
}

/// `renames` maps new checkout-relative paths to old ones.
fn changes_between(
    repo: &Path,
    base: &Snapshot,
    head: &Snapshot,
    renames: &BTreeMap<String, String>,
) -> Result<Vec<ChangedFile>, String> {
    let prefix = git_prefix(repo)?;
    let entries: std::collections::HashMap<_, _> =
        base.entries.iter().map(|e| (e.path.as_str(), e)).collect();
    let mut changes: Vec<_> = head
        .entries
        .iter()
        // An entry without an id stands for something Git could not read, not for a file.
        .filter(|entry| entry.oid.is_some())
        .filter_map(|entry| {
            let path = &entry.path;
            let old = if let Some(name) = renames.get(&format!("{prefix}{path}")) {
                // A rename into the captured subtree has no readable base here.
                name.strip_prefix(&prefix)
            } else {
                Some(path.as_str())
            };
            let before = old.and_then(|name| entries.get(name));
            if before.is_some_and(|b| b.oid == entry.oid) {
                return None;
            }
            let added = before.is_none() && old == Some(path.as_str());
            Some(changed_file(
                path,
                old.and_then(|name| base.files.get(name)),
                head.files.get(path),
                added,
            ))
        })
        .collect();
    changes.sort_by(|a, b| js_cmp(&a.path, &b.path));
    Ok(changes)
}
