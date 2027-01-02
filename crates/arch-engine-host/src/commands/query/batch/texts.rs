//! Text of the files a batch asks for, read from the same head state as its answers.

use std::collections::BTreeMap;

use arch_engine_engine::glob_match;
use arch_engine_types::Snapshot;

/// Every listed file matching one of `globs`, with its text. A listed file without readable
/// text maps to `None`; nothing is read from the disk.
pub(super) fn matching_texts(
    head: &Snapshot,
    globs: &[String],
) -> BTreeMap<String, Option<String>> {
    head.entries
        .iter()
        .filter(|entry| globs.iter().any(|glob| glob_match(glob, &entry.path)))
        .map(|entry| (entry.path.clone(), head.files.get(&entry.path).cloned()))
        .collect()
}
