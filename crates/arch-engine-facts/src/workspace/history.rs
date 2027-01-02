//! Chains the renames of a file through its history.

use std::collections::{HashMap, HashSet};

use crate::workspace::model::{ActivityFile, ChangeEvent, HistoryData};

// @topic cochange-statistics
/// Names every file by its path at the newest commit. Only renames Git detected per commit are
/// followed; a re-added path starts a new file.
pub fn chain_renames(history: &HistoryData) -> HistoryData {
    let mut forward: HashMap<String, String> = HashMap::new();
    let mut events: Vec<ChangeEvent> = history.events.clone();
    for (event, original) in events.iter_mut().zip(&history.events).rev() {
        event.files = original
            .files
            .iter()
            .map(|file| {
                let path = forward.get(&file.path).unwrap_or(&file.path).clone();
                ActivityFile {
                    recorded_path: (path != file.path).then(|| file.path.clone()),
                    path,
                    previous_path: None,
                    added: file.added,
                    removed: file.removed,
                    status: file.status.clone(),
                }
            })
            .collect();
        for file in &original.files {
            if file.status == "added" || file.status == "renamed" {
                forward.remove(&file.path);
            }
        }
        for (file, renamed) in original.files.iter().zip(&event.files) {
            if let Some(previous) = file.previous_path.as_ref().filter(|p| !p.is_empty()) {
                forward.insert(previous.clone(), renamed.path.clone());
            }
        }
    }
    HistoryData {
        events,
        ..history.clone()
    }
}

// @topic git-history-parsing
/// The commits must lead from base to head, each the parent of the next.
pub fn check_chain(history: &HistoryData) -> Result<(), String> {
    let mut seen = HashSet::new();
    let mut parent = history.base.as_deref();
    for event in &history.events {
        let id = event.id.as_deref();
        if parent.is_none() || event.parent.as_deref() != parent || !seen.insert(id) {
            return Err("Captured history is not a first-parent chain".to_string());
        }
        parent = id;
    }
    if parent.is_none() || parent != history.head.as_deref() {
        return Err("Captured history does not reach its pinned head".to_string());
    }
    Ok(())
}

// @topic git-history-parsing
/// Names each file of a commit by its path at head, then steps `live` back before that commit.
/// Every file resolves against the same post-commit paths before renames are reversed.
pub fn previous_paths<'a>(
    live: &mut HashMap<String, &'a str>,
    files: &[ActivityFile],
) -> Vec<Option<&'a str>> {
    let keys: Vec<_> = files
        .iter()
        .map(|file| {
            live.get(&file.path)
                .copied()
                .filter(|_| file.status != "removed")
        })
        .collect();
    for file in files {
        if file.status == "added" || file.status == "renamed" {
            live.remove(&file.path);
        }
    }
    for (file, key) in files.iter().zip(&keys) {
        if file.status == "renamed"
            && let (Some(previous), Some(key)) = (&file.previous_path, key)
        {
            live.insert(previous.clone(), *key);
        }
    }
    keys
}
