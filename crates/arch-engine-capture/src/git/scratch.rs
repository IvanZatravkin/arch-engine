//! The private side of a staged or working state, and how Git is run against it.

use std::collections::{BTreeSet, HashSet};
use std::path::Path;

use super::GitCaptureError;
use super::interrupt::PrivateFolder;
use super::process::GitEnv;
use super::warnings::run_noted;

/// Keeps Git from writing a shared index or a cache beside the real one.
const STATE_FLAGS: [&str; 8] = [
    "-c",
    "core.splitIndex=false",
    "-c",
    "core.untrackedCache=false",
    "-c",
    "core.safecrlf=false",
    "-c",
    "core.ignoreStat=false",
];

/// What reading a staged or working state needs beyond its tree id.
#[derive(Debug, Default)]
pub(super) struct Scratch {
    pub(super) env: GitEnv,
    /// Checkout-relative paths listed with an id whose content was never stored.
    pub(super) not_stored: BTreeSet<String>,
    /// Checkout-relative changed paths whose conversion filter was not run.
    pub(super) filtered: HashSet<String>,
    /// What Git warned about while still succeeding.
    pub(super) notes: BTreeSet<String>,
    pub(super) _folder: Option<PrivateFolder>,
}

pub(super) fn run_state(
    root: &Path,
    env: &GitEnv,
    args: &[&str],
    input: Option<&[u8]>,
    notes: &mut BTreeSet<String>,
) -> Result<Vec<u8>, GitCaptureError> {
    let args: Vec<&str> = STATE_FLAGS.iter().chain(args).copied().collect();
    run_noted(root, env, &args, input, notes)
}

pub(super) fn nul_list<'a>(paths: impl IntoIterator<Item = &'a Vec<u8>>) -> Vec<u8> {
    let mut list = Vec::new();
    for path in paths {
        list.extend_from_slice(path);
        list.push(0);
    }
    list
}
