//! Builds a history from a repository: the first-parent history between
//! two revisions, and the structural comparison of each step with the one before it. The checks of
//! a finished history are in `arch_engine_inputs::git_history`.

use std::path::{Path, PathBuf};

use arch_engine_facts::connectors::checks::{CaptureContext, enforce_revision_match};
use arch_engine_facts::connectors::model::ConnectorResult;
use arch_engine_facts::workspace::model::{
    ActivityFile, ChangeEvent, HistoryData, StructuralEvent,
};
use arch_engine_inputs::git_history::check_history_data;
use arch_engine_types::Config;
use indexmap::IndexMap;

use crate::git::{resolve_revision, run_readonly_git};

// @topic git-history-parsing
/// A range that has passed every refusal, so that a refused one costs no analysis.
#[derive(Debug)]
pub struct HistoryPlan {
    repo: PathBuf,
    base: String,
    head: String,
    /// The first-parent chain after `base`, oldest first; empty or ending in `head`.
    commits: Vec<String>,
    broad_threshold: f64,
}

impl HistoryPlan {
    /// Whether the range holds a commit, so that structural history reads the endpoints.
    pub fn has_commits(&self) -> bool {
        !self.commits.is_empty()
    }

    // @topic git-history-parsing
    pub fn head(&self) -> &str {
        &self.head
    }
}

// @topic git-history-parsing
/// A structural comparison for one commit, supplied by the caller that owns analysis.
pub type StructuralStep<'a> =
    &'a mut dyn FnMut(&Path, &str, &str, &Config) -> Result<Vec<StructuralEvent>, String>;

fn git_text(repo: &Path, args: &[&str]) -> Result<String, String> {
    let output = run_readonly_git(repo, args, None).map_err(|error| error.to_string())?;
    // `Buffer.toString()`: bytes that are not UTF-8 become U+FFFD.
    Ok(String::from_utf8_lossy(&output).into_owned())
}

fn parse_commit_metadata(meta: &str) -> (String, String) {
    let mut fields = meta.split('\0');
    let date = fields.next().unwrap_or_default();
    let committed_at = date
        .strip_suffix('Z')
        .map_or_else(|| date.to_owned(), |date| format!("{date}+00:00"));
    (committed_at, fields.next().unwrap_or_default().to_owned())
}

// @topic git-history-parsing
/// The files of `git diff --name-status -z`, without their line counts.
pub fn parse_name_status(text: &str) -> Result<Vec<ActivityFile>, String> {
    let parts: Vec<&str> = text.split('\0').collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i + 1 < parts.len() {
        let (status, from) = (parts[i], parts[i + 1]);
        i += 2;
        let (path, previous_path, status) = if status.starts_with(['R', 'C']) {
            let to = *parts.get(i).ok_or("Truncated rename record")?;
            i += 1;
            if status.starts_with('R') {
                (to, Some(from), "renamed")
            } else {
                (to, None, "added")
            }
        } else {
            let status = match status {
                "A" => "added",
                "D" => "removed",
                _ => "modified",
            };
            (from, None, status)
        };
        out.push(ActivityFile {
            path: path.to_string(),
            previous_path: previous_path.map(str::to_string),
            recorded_path: None,
            added: None,
            removed: None,
            status: status.to_string(),
        });
    }
    Ok(out)
}

// @topic git-history-parsing
/// Lines added and removed; both are unknown for a binary file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LineCounts {
    pub added: Option<u64>,
    pub removed: Option<u64>,
}

fn line_count(value: &str) -> Result<Option<u64>, String> {
    if value == "-" {
        return Ok(None);
    }
    if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err("Invalid numstat count".to_string());
    }
    Ok(Some(value.parse().unwrap_or(u64::MAX)))
}

// @topic git-history-parsing
/// The counts of `git diff --numstat -z`, by the path each file has afterwards.
pub fn parse_numstat(text: &str) -> Result<IndexMap<String, LineCounts>, String> {
    let tokens: Vec<&str> = text.split('\0').collect();
    let mut out = IndexMap::new();
    let mut i = 0;
    while i + 1 < tokens.len() {
        let mut fields = tokens[i].splitn(3, '\t');
        i += 1;
        let (Some(added), Some(removed), Some(mut path)) =
            (fields.next(), fields.next(), fields.next())
        else {
            return Err("Invalid Git numstat record".to_string());
        };
        // A rename leaves the path empty and puts the old and the new one in the next two tokens.
        if path.is_empty() {
            path = tokens.get(i + 1).ok_or("Truncated numstat rename")?;
            i += 2;
        }
        let counts = LineCounts {
            added: line_count(added)?,
            removed: line_count(removed)?,
        };
        out.insert(path.to_string(), counts);
    }
    Ok(out)
}

// @topic git-history-parsing
/// Resolves the range and refuses a bad limit, a bad threshold, too long a range, or a base off
/// the head's first-parent chain, in that order. The numbers are what `Number(…)` made of the
/// options.
pub fn plan_history(
    repo: &Path,
    base_ref: &str,
    head_ref: &str,
    limit: f64,
    broad_threshold: f64,
) -> Result<HistoryPlan, String> {
    let base = resolve_revision(repo, base_ref).map_err(|error| error.to_string())?;
    let head = resolve_revision(repo, head_ref).map_err(|error| error.to_string())?;
    let range = format!("{base}..{head}");
    let listed = git_text(
        repo,
        &[
            "rev-list",
            "--first-parent",
            "--reverse",
            "--parents",
            &range,
            "--",
        ],
    )?;
    let rows: Vec<&str> = listed
        .trim()
        .split('\n')
        .filter(|row| !row.is_empty())
        .collect();
    if limit.fract() != 0.0 || !(1.0..=10000.0).contains(&limit) {
        return Err("history limit must be 1..10000".to_string());
    }
    if broad_threshold.fract() != 0.0 || broad_threshold < 1.0 {
        return Err("broad threshold must be positive".to_string());
    }
    if rows.len() as f64 > limit {
        return Err(format!(
            "History has {} first-parent commits, exceeding --history-limit {limit}. Choose a smaller interval or explicitly raise the limit; history was not silently sampled.",
            rows.len()
        ));
    }
    let mut commits: Vec<String> = Vec::with_capacity(rows.len());
    for row in rows {
        let mut ids = row.split(' ');
        let id = ids.next().unwrap_or_default();
        if ids.next() != Some(commits.last().unwrap_or(&base).as_str()) {
            return Err("History base is not on the selected head first-parent chain. Choose a first-parent ancestor (or analyze endpoints without --history).".to_string());
        }
        commits.push(id.to_string());
    }
    if *commits.last().unwrap_or(&base) != head {
        return Err("No complete first-parent path from base to head".to_string());
    }
    Ok(HistoryPlan {
        repo: repo.to_path_buf(),
        base,
        head,
        commits,
        broad_threshold,
    })
}

// @topic git-history-parsing
/// One event for each commit of the plan. `progress` takes the number done, the total and the
/// commit just finished.
pub fn read_history(
    plan: HistoryPlan,
    config: &Config,
    mut structural: Option<StructuralStep<'_>>,
    progress: &mut dyn FnMut(usize, usize, &str),
) -> Result<HistoryData, String> {
    let HistoryPlan {
        repo,
        base,
        head,
        commits,
        broad_threshold,
    } = plan;
    let total = commits.len();
    let mut events = Vec::with_capacity(total);
    for (order, id) in commits.iter().enumerate() {
        let parent = order.checked_sub(1).map_or(&base, |i| &commits[i]);
        // Without the flag, `log.showSignature` of the repository runs its signature program.
        let format = "--format=%cI%x00%s%x00";
        let show = ["show", "-s", "--no-show-signature", format, id, "--"];
        let meta = git_text(&repo, &show)?;
        let diff = |format: &str| {
            git_text(
                &repo,
                &[
                    "diff",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-relative",
                    "-M",
                    parent,
                    id,
                    format,
                    "-z",
                    "--",
                ],
            )
        };
        let mut files = parse_name_status(&diff("--name-status")?)?;
        let counts = parse_numstat(&diff("--numstat")?)?;
        for file in &mut files {
            let found = counts.get(&file.path);
            file.added = Some(found.and_then(|c| c.added));
            file.removed = Some(found.and_then(|c| c.removed));
        }
        let mut changes = None;
        if let Some(step) = structural.as_mut() {
            changes = Some(step(&repo, parent, id, config)?);
        }
        let (committed_at, subject) = parse_commit_metadata(&meta);
        events.push(ChangeEvent {
            id: Some(id.clone()),
            parent: Some(parent.clone()),
            order: Some(order as u64),
            subject: Some(subject),
            committed_at: Some(committed_at),
            broad: Some(files.len() as f64 >= broad_threshold),
            files,
            structural: changes,
        });
        progress(order + 1, total, id);
    }
    let compared = if structural.is_some() {
        "Structural events are bounded static comparisons at every selected commit; unresolved relationships remain unknown."
    } else {
        "File activity only. Intermediate dependency changes were not analyzed."
    };
    Ok(HistoryData {
        schema_version: 1,
        base: Some(base),
        head: Some(head),
        policy: Some("first-parent".to_string()),
        unit: Some("commit".to_string()),
        events,
        complete: Some(true),
        structural_complete: Some(structural.is_some()),
        broad_threshold: Some(broad_threshold as u64),
        limitations: Some(
            [
                "First-parent integration commits, not inferred PRs or independent feature changes.",
                "Broad commits are tagged by changed-path count, not claimed to be mechanical.",
                "File activity follows recorded paths and explicit renames; arbitrary semantic moves and path reuse are not inferred.",
                compared,
            ]
            .map(str::to_string)
            .to_vec(),
        ),
    })
}

// @topic git-history-parsing
/// `read_history` with the standard connector checks: a head other than the captured one is
/// refused unless the context allows it.
pub fn read_git_history_connector(
    plan: HistoryPlan,
    config: &Config,
    structural: Option<StructuralStep<'_>>,
    progress: &mut dyn FnMut(usize, usize, &str),
    context: Option<&CaptureContext>,
) -> Result<ConnectorResult<HistoryData>, String> {
    let history = read_history(plan, config, structural, progress)?;
    // Only what the check reads: the context also holds the captured texts.
    let checked = CaptureContext {
        head_revision: context
            .and_then(|c| c.head_revision.clone())
            .or_else(|| history.head.clone()),
        revision_side: context.and_then(|c| c.revision_side.clone()),
        ..CaptureContext::default()
    };
    let result = check_history_data(history, Some(&checked), None, None, None);
    enforce_revision_match(
        "git-history",
        &result.checks.revision,
        context.is_some_and(|c| c.allow_revision_mismatch),
    )?;
    Ok(result)
}

#[cfg(test)]
mod tests;
