//! Conversion filters are never run; a changed file that has one counts as not captured.

use std::collections::{BTreeSet, HashSet};
use std::path::Path;

use super::GitCaptureError;
use super::entries::GIT_TIMEOUT;
use super::process::{GitEnv, spawn_git_in};
use super::scratch::{Scratch, nul_list, run_state};

/// Replaces every configured conversion filter with none, so that no program named by the
/// repository runs. Returns the names that would have converted added content.
pub(super) fn disable_filters(
    root: &Path,
    env: &mut GitEnv,
) -> Result<HashSet<String>, GitCaptureError> {
    // Settings passed down by an outer `git -c` would override the replacements.
    env.push(("GIT_CONFIG_PARAMETERS".into(), None));
    let args = [
        "config",
        "--null",
        "--name-only",
        "--get-regexp",
        "^filter\\.",
    ];
    let output = spawn_git_in(root, env, &args, None, GIT_TIMEOUT)?;
    // 1 means that nothing matched.
    if !matches!(output.code(), Some(0 | 1)) {
        return Err(output.failure());
    }
    let mut names = BTreeSet::new();
    let mut converting = HashSet::new();
    for key in String::from_utf8_lossy(output.stdout()).split('\0') {
        let Some((name, variable)) = key
            .strip_prefix("filter.")
            .and_then(|rest| rest.rsplit_once('.'))
        else {
            continue;
        };
        names.insert(name.to_string());
        if variable == "clean" || variable == "process" {
            converting.insert(name.to_string());
        }
    }
    let inherited: usize = std::env::var("GIT_CONFIG_COUNT")
        .ok()
        .and_then(|count| count.parse().ok())
        .unwrap_or(0);
    let mut count = inherited;
    for name in names {
        for (variable, value) in [("clean", ""), ("process", ""), ("required", "false")] {
            let key = format!("filter.{name}.{variable}");
            env.push((format!("GIT_CONFIG_KEY_{count}").into(), Some(key.into())));
            env.push((
                format!("GIT_CONFIG_VALUE_{count}").into(),
                Some(value.into()),
            ));
            count += 1;
        }
    }
    env.push(("GIT_CONFIG_COUNT".into(), Some(count.to_string().into())));
    Ok(converting)
}

pub(super) fn record_filtered(
    root: &Path,
    scratch: &mut Scratch,
    reading: &GitEnv,
    converting: &HashSet<String>,
    paths: &BTreeSet<Vec<u8>>,
) -> Result<(), GitCaptureError> {
    if converting.is_empty() {
        return Ok(());
    }
    let args = ["check-attr", "-z", "--stdin", "filter"];
    let out = run_state(
        root,
        reading,
        &args,
        Some(&nul_list(paths)),
        &mut scratch.notes,
    )?;
    // path, attribute, value
    let fields: Vec<&[u8]> = out.split(|&b| b == 0).collect();
    for record in fields.as_chunks::<3>().0 {
        if converting.contains(String::from_utf8_lossy(record[2]).as_ref()) {
            let path = String::from_utf8_lossy(record[0]).into_owned();
            scratch.filtered.insert(path);
        }
    }
    Ok(())
}
