use std::collections::BTreeSet;

use arch_engine_facts::connectors::exports::{normalize_path, strip_root};

/// Adds the paths and returns the number of lines not understood. Continued lines are not joined.
pub(super) fn parse(text: &str, paths: &mut BTreeSet<String>) -> usize {
    let mut not_understood = 0;
    for line in text.lines() {
        if line.trim().is_empty() || line.starts_with('#') {
            continue;
        }
        let whole = line;
        let line = whole.strip_suffix('\\').unwrap_or(whole);
        let continued = line != whole;
        not_understood += usize::from(continued);
        let dependencies = if let Some((_, right)) = line.split_once(": ") {
            right
        } else if line.ends_with(':') {
            ""
        } else {
            not_understood += usize::from(!continued);
            continue;
        };
        let mut path = String::new();
        let mut previous_backslash = false;
        for character in dependencies.chars() {
            if character == ' ' && !previous_backslash {
                if !path.is_empty() {
                    paths.insert(path.replace("\\ ", " "));
                    path.clear();
                }
            } else {
                path.push(character);
            }
            previous_backslash = character == '\\';
        }
        if !path.is_empty() {
            paths.insert(path.replace("\\ ", " "));
        }
    }
    not_understood
}

pub(super) fn root(raw: &str) -> Option<String> {
    normalize_path(raw).filter(|path| is_absolute(path))
}

pub(super) fn resolve(raw: &str, root: &str, folder: &str) -> Result<String, String> {
    let slashed = raw.replace('\\', "/");
    let full = if is_absolute(&slashed) {
        slashed
    } else if folder.is_empty() {
        format!("{root}/{slashed}")
    } else {
        format!("{root}/{folder}/{slashed}")
    };
    let full = normalize_path(&full).ok_or_else(|| raw.to_owned())?;
    strip_root(&full, root).ok_or(full)
}

fn is_absolute(path: &str) -> bool {
    let bytes = path.as_bytes();
    path.starts_with('/')
        || (bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && bytes[2] == b'/')
}
