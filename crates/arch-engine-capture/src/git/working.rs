//! Brings a private index up to the working files.

use std::collections::{BTreeSet, HashSet};
use std::ffi::OsStr;
use std::fs;
use std::io::ErrorKind;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

use arch_engine_types::languages::is_secret_env_file;

use super::GitCaptureError;
use super::entries::is_obvious_binary;
use super::filters::record_filtered;
use super::process::GitEnv;
use super::scratch::{Scratch, nul_list, run_state};

const PASSES: usize = 5;

/// A file on disk is read from disk: the private index forgets that it was to be skipped or
/// assumed unchanged. A file that is absent keeps its flag and is read from the index.
fn read_present_files_from_disk(
    root: &Path,
    scratch: &mut Scratch,
    reading: &GitEnv,
) -> Result<(), GitCaptureError> {
    let args = ["ls-files", "-v", "-z"];
    let out = run_state(root, reading, &args, None, &mut scratch.notes)?;
    let (mut assumed, mut skipped) = (Vec::new(), Vec::new());
    // A tag, a space and the path; lower case means assume-unchanged, `S` skip-worktree.
    for record in out.split(|&b| b == 0) {
        let Some((&[tag, _], path)) = record.split_first_chunk::<2>() else {
            continue;
        };
        let flagged = tag.is_ascii_lowercase() || tag == b'S';
        if !flagged || !present(root, path) {
            continue;
        }
        if tag.is_ascii_lowercase() {
            assumed.push(path.to_vec());
        }
        if tag.eq_ignore_ascii_case(&b'S') {
            skipped.push(path.to_vec());
        }
    }
    for (paths, clear) in [
        (assumed, "--no-assume-unchanged"),
        (skipped, "--no-skip-worktree"),
    ] {
        if !paths.is_empty() {
            let args = ["update-index", clear, "-z", "--stdin"];
            let list = nul_list(&paths);
            run_state(root, &scratch.env, &args, Some(&list), &mut scratch.notes)?;
        }
    }
    Ok(())
}

/// Anything but a clear "not there" counts: Git then reads it, or says why it cannot.
fn present(root: &Path, path: &[u8]) -> bool {
    match fs::symlink_metadata(root.join(OsStr::from_bytes(path))) {
        Ok(_) => true,
        Err(error) => !matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory),
    }
}

/// Paths whose working file differs from the private index, and untracked files.
fn pending_paths(
    root: &Path,
    scratch: &mut Scratch,
    reading: &GitEnv,
) -> Result<BTreeSet<Vec<u8>>, GitCaptureError> {
    let changed = [
        "diff-files",
        "--name-only",
        "-z",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=all",
    ];
    let untracked = ["ls-files", "--others", "--exclude-standard", "-z"];
    let mut out = run_state(root, &scratch.env, &changed, None, &mut scratch.notes)?;
    // Ignore rules may exist only in the index, whose content is in the repository's objects.
    let mut listing = BTreeSet::new();
    out.extend(run_state(root, reading, &untracked, None, &mut listing)?);
    // A file Git could not read here may hold ignore rules, so ignored files could be copied.
    let unread = |note: &&String| note.starts_with("warning: unable to access '");
    if let Some(warning) = listing.iter().find(unread) {
        return Err(GitCaptureError::Invalid(warning.clone()));
    }
    scratch.notes.append(&mut listing);
    Ok(out
        .split(|&b| b == 0)
        // A trailing slash is a nested repository, which is not part of this one.
        .filter(|path| !path.is_empty() && !path.ends_with(b"/"))
        .map(<[u8]>::to_vec)
        .collect())
}

/// Updates the private index until it matches the working files at one moment.
pub(super) fn add_working_files(
    root: &Path,
    scratch: &mut Scratch,
    reading: &GitEnv,
    converting: &HashSet<String>,
    after_pass: &mut dyn FnMut(),
) -> Result<(), GitCaptureError> {
    read_present_files_from_disk(root, scratch, reading)?;
    for pass in 0..=PASSES {
        let pending = pending_paths(root, scratch, reading)?;
        let Some(first) = pending.first() else {
            return Ok(());
        };
        if pass == PASSES {
            return Err(GitCaptureError::Invalid(format!(
                "The working files changed while they were being read, last: {}. Run the check again.",
                String::from_utf8_lossy(first)
            )));
        }
        record_filtered(root, scratch, reading, converting, &pending)?;
        // Secrets and binaries are listed with an id; their content is never stored.
        let (listed, stored): (Vec<&Vec<u8>>, Vec<&Vec<u8>>) = pending.iter().partition(|path| {
            let path = String::from_utf8_lossy(path);
            is_secret_env_file(&path) || is_obvious_binary(&path)
        });
        scratch.not_stored.extend(
            listed
                .iter()
                .map(|path| String::from_utf8_lossy(path).into_owned()),
        );
        for (paths, info_only) in [(stored, false), (listed, true)] {
            if paths.is_empty() {
                continue;
            }
            let mut args = vec!["update-index"];
            if info_only {
                args.push("--info-only");
            }
            args.extend(["--add", "--remove", "--replace", "-z", "--stdin"]);
            let list = nul_list(paths);
            run_state(root, &scratch.env, &args, Some(&list), &mut scratch.notes)?;
        }
        after_pass();
    }
    Ok(())
}
