//! What Git warned about while succeeding: it left something out, so the capture says what.

use std::collections::BTreeSet;
use std::ffi::OsString;
use std::io::Write;
use std::path::Path;

use arch_engine_types::snapshot::CapturedEntry;

use super::GitCaptureError;
use super::entries::GIT_TIMEOUT;
use super::process::spawn_git_in;

const FOLDER: &str = "warning: could not open directory '";

/// [`super::process::run_git_in`], keeping the warnings of a command that succeeded.
pub(super) fn run_noted(
    repo: &Path,
    env: &[(OsString, Option<OsString>)],
    args: &[&str],
    input: Option<&[u8]>,
    notes: &mut BTreeSet<String>,
) -> Result<Vec<u8>, GitCaptureError> {
    let output = spawn_git_in(repo, env, args, input, GIT_TIMEOUT)?;
    // A closed stderr must not fail a capture.
    let _ = std::io::stderr().write_all(output.stderr());
    if output.code() != Some(0) {
        return Err(output.failure());
    }
    notes.extend(
        String::from_utf8_lossy(output.stderr())
            .lines()
            .filter(|line| !line.trim().is_empty() && !line.starts_with("hint:"))
            .map(str::to_string),
    );
    Ok(output.stdout().to_vec())
}

fn entry(path: &str, availability: String) -> CapturedEntry {
    CapturedEntry {
        path: path.to_string(),
        oid: None,
        size: None,
        mode: None,
        availability,
    }
}

/// One entry for each folder Git could not open, and one for all other warnings together.
/// `prefix` is the captured folder relative to the checkout, which Git's paths are relative to.
pub(super) fn gap_entries(notes: &BTreeSet<String>, prefix: &str) -> Vec<CapturedEntry> {
    let mut entries = Vec::new();
    let mut other = Vec::new();
    for note in notes {
        let folder = note
            .strip_prefix(FOLDER)
            .and_then(|rest| rest.rsplit_once("': "));
        let Some((folder, _)) = folder else {
            other.push(note.as_str());
            continue;
        };
        if let Some(inside) = folder.strip_prefix(prefix) {
            let inside = inside.trim_end_matches('/');
            let path = if inside.is_empty() { "." } else { inside };
            entries.push(entry(path, "unreadable".to_string()));
        } else if prefix.starts_with(folder) {
            entries.push(entry(".", "unreadable".to_string()));
        }
    }
    if !other.is_empty() {
        // The reason stands in parentheses in the gap's text.
        let text = other.join("; ").replace('(', "[").replace(')', "]");
        entries.push(entry(".", format!("git-warning: {text}")));
    }
    entries
}
