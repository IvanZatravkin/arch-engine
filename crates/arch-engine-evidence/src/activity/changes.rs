//! History per landing: the size of each commit, and one row per path it changed.

use std::collections::BTreeSet;

use arch_engine_types::graph::attach::{Family, JoinKey};
use arch_engine_types::graph::{LimitScope, ProviderOutput};
use serde_json::{Map, Value, json};

use super::entity;
use crate::{ActivityCommit, ActivityDelta, Capture, HistoryMode, commit_entity_id};

pub(super) const COMMIT_FILES: Family = Family {
    kind: "git-commit-files",
    provider: "git-activity",
    key: JoinKey::EntityId,
    link_roles: &[],
};

pub(super) const PATH_CHANGE: Family = Family {
    kind: "git-path-change",
    provider: "git-activity",
    key: JoinKey::File,
    link_roles: &[],
};

const EXAMPLES: usize = 3;

/// The rows a query asked for, and the paths among them that have no file to point at.
pub(super) struct Changes {
    commit_files: bool,
    path_changes: bool,
    mode: &'static str,
    max_files: usize,
    homeless_ids: Vec<String>,
    homeless_paths: BTreeSet<String>,
}

impl Changes {
    pub(super) fn new(capture: &Capture<'_>, output: &mut ProviderOutput) -> Self {
        let args = capture.args();
        let changes = Self {
            commit_files: capture.requests(&COMMIT_FILES),
            path_changes: capture.requests(&PATH_CHANGE),
            mode: match args.and_then(|a| a.history_mode).unwrap_or_default() {
                HistoryMode::Landings => "landings",
                HistoryMode::Direct => "direct",
            },
            // The same limit, and default, that decides what the pair statistics leave out.
            max_files: args.and_then(|a| a.max_commit_files).unwrap_or_default().0,
            homeless_ids: Vec::new(),
            homeless_paths: BTreeSet::new(),
        };
        for (wanted, family) in [
            (changes.commit_files, COMMIT_FILES),
            (changes.path_changes, PATH_CHANGE),
        ] {
            if wanted {
                output.collected.insert(family.kind.into());
            }
        }
        changes
    }

    /// `head_paths` holds, for each delta, the file it is today if that is known.
    pub(super) fn add(
        &mut self,
        output: &mut ProviderOutput,
        commit: &ActivityCommit,
        head_paths: &[Option<String>],
    ) {
        if self.commit_files {
            let mut attrs = self.cutoff(commit);
            let id = commit_entity_id(&commit.id);
            attrs.insert("joinKey".into(), json!(id));
            output.entities.push(entity(
                COMMIT_FILES,
                format!("{}:{}", COMMIT_FILES.kind, commit.id),
                commit.id.clone(),
                None,
                Value::Object(attrs),
            ));
        }
        if !self.path_changes {
            return;
        }
        for (ordinal, (delta, head_path)) in commit.files.iter().zip(head_paths).enumerate() {
            let id = format!("{}:{}:{ordinal}", PATH_CHANGE.kind, commit.id);
            let path = delta.new_path.as_ref().or(delta.old_path.as_ref());
            let path = path.cloned().unwrap_or_default();
            if head_path.is_none() {
                self.homeless_ids.push(id.clone());
                self.homeless_paths.insert(path.clone());
            }
            let attrs = self.path_attrs(commit, delta, head_path.as_deref());
            output.entities.push(entity(
                PATH_CHANGE,
                id,
                path,
                head_path.as_deref(),
                Value::Object(attrs),
            ));
        }
    }

    fn cutoff(&self, commit: &ActivityCommit) -> Map<String, Value> {
        let touched = commit.files.len();
        let excluded = touched > self.max_files;
        let mut attrs = Map::from_iter([
            ("historyMode".into(), json!(self.mode)),
            ("touched".into(), json!(touched)),
            ("maxCommitFiles".into(), json!(self.max_files)),
            ("pairExcluded".into(), json!(excluded)),
        ]);
        if let Some(parent) = commit.parents.first() {
            attrs.insert("firstParent".into(), json!(parent));
        }
        if excluded {
            let reason = format!(
                "This commit changes {touched} files, more than the limit of {}, so the pair statistics leave it out.",
                self.max_files
            );
            attrs.insert("reason".into(), json!(reason));
        }
        attrs
    }

    fn path_attrs(
        &self,
        commit: &ActivityCommit,
        delta: &ActivityDelta,
        head_path: Option<&str>,
    ) -> Map<String, Value> {
        let mut attrs = self.cutoff(commit);
        attrs.insert("sha".into(), json!(commit.id));
        // Only renames are asked of Git, so the two paths say all there is to say.
        let status = match (&delta.old_path, &delta.new_path) {
            (None, _) => "A",
            (_, None) => "D",
            (Some(old), Some(new)) if old != new => "R",
            _ => "M",
        };
        attrs.insert("status".into(), json!(status));
        for (name, path) in [
            ("oldPath", delta.old_path.as_deref()),
            ("newPath", delta.new_path.as_deref()),
            ("headPath", head_path),
        ] {
            if let Some(path) = path {
                attrs.insert(name.into(), json!(path));
            }
        }
        for (name, lines) in [("added", delta.added), ("deleted", delta.deleted)] {
            if let (false, Some(lines)) = (delta.binary, lines) {
                attrs.insert(name.into(), json!(lines));
            }
        }
        attrs
    }

    /// One limit for all the paths without a place, not one for each.
    pub(super) fn finish(self, output: &mut ProviderOutput) {
        let count = self.homeless_ids.len();
        if count == 0 {
            return;
        }
        let examples = self.homeless_paths.iter().take(EXAMPLES);
        let examples = examples.map(String::as_str).collect::<Vec<_>>().join(", ");
        let detail = format!(
            "{count} path change(s) point at no file of the inspected head, because the file is gone, ambiguous or outside the project, for example: {examples}."
        );
        output.limit_scopes.insert(
            output.limits.len(),
            LimitScope {
                families: vec![PATH_CHANGE.kind.into()],
                subjects: Some(self.homeless_ids),
                paths: None,
            },
        );
        output.limits.push(arch_engine_engine::graph::limits::limit(
            PATH_CHANGE.provider,
            "not-collected",
            detail,
        ));
    }
}
