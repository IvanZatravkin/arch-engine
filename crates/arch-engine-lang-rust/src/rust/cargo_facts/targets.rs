use crate::rust::cargo::{Manifest, TomlVal, posix_join};
use arch_engine_types::EngineSnapshot;

use super::string;

/// Kind, folder, and the setting that turns automatic discovery off.
const TARGET_KINDS: [(&str, &str, &str); 5] = [
    ("lib", "", ""),
    ("bin", "src/bin", "autobins"),
    ("test", "tests", "autotests"),
    ("example", "examples", "autoexamples"),
    ("bench", "benches", "autobenches"),
];

pub(super) fn crate_targets(
    manifest: &Manifest,
    directory: &str,
    package: &str,
    lib_root: Option<&str>,
    snapshot: &EngineSnapshot,
) -> (Vec<String>, Vec<(&'static str, String)>) {
    let mut roots = Vec::new();
    let mut targets: Vec<(&'static str, String)> = lib_root
        .map(|root| ("lib", root.to_string()))
        .into_iter()
        .collect();
    for (kind, folder, _) in TARGET_KINDS {
        let raw = manifest.doc.get(kind);
        let entries = match raw {
            Some(TomlVal::Array(entries)) => entries.iter().collect(),
            other => other.into_iter().collect::<Vec<_>>(),
        };
        for entry in entries.into_iter().filter_map(TomlVal::as_table) {
            let path = if let Some(path) = string(Some(entry), "path") {
                let path = posix_join(directory, path);
                roots.push(path.clone());
                Some(path)
            } else {
                string(Some(entry), "name")
                    .filter(|_| kind != "lib")
                    .map(|name| {
                        let direct = posix_join(directory, &format!("{folder}/{name}.rs"));
                        let nested = posix_join(directory, &format!("{folder}/{name}/main.rs"));
                        let main = posix_join(directory, "src/main.rs");
                        let present = |path: &String| snapshot.files.contains_key(path);
                        if present(&direct) {
                            direct
                        } else if present(&nested) {
                            nested
                        } else if kind == "bin" && name == package && present(&main) {
                            main
                        } else {
                            direct
                        }
                    })
            };
            if let Some(path) = path
                && !targets.iter().any(|(k, p)| *k == kind && *p == path)
            {
                targets.push((kind, path));
            }
        }
    }
    for (kind, path) in found_by_cargo(manifest, directory, snapshot) {
        if !targets.iter().any(|(_, known)| *known == path) {
            targets.push((kind, path));
        }
    }
    (roots, targets)
}

/// Roots Cargo finds without an entry in the manifest: `tests/<name>/main.rs` and its like, and
/// the build script. `tests/<name>.rs` needs no manifest to be known as a root.
fn found_by_cargo(
    manifest: &Manifest,
    directory: &str,
    snapshot: &EngineSnapshot,
) -> Vec<(&'static str, String)> {
    let package = manifest.doc.get("package").and_then(TomlVal::as_table);
    let setting = |key: &str| package.and_then(|package| package.get(key));
    let edition_2015 = setting("edition").is_none_or(|edition| edition.as_str() == Some("2015"));
    let script = match setting("build") {
        Some(TomlVal::Bool(false)) => None,
        Some(TomlVal::Str(path)) => Some(path.as_str()),
        _ => Some("build.rs"),
    };
    let mut found: Vec<(&'static str, String)> = script
        .map(|path| ("build", posix_join(directory, path)))
        .filter(|(_, path)| snapshot.files.contains_key(path))
        .into_iter()
        .collect();
    for (kind, folder, automatic) in &TARGET_KINDS[1..] {
        let automatic = setting(automatic)
            .and_then(TomlVal::as_bool)
            .unwrap_or(!edition_2015 || manifest.doc.get(*kind).is_none());
        if !automatic {
            continue;
        }
        let prefix = format!("{}/", posix_join(directory, folder));
        let files = snapshot.files.range(prefix.clone()..);
        found.extend(
            files
                .map(|(file, _)| file)
                .take_while(|file| file.starts_with(&prefix))
                .filter(|file| {
                    file[prefix.len()..]
                        .strip_suffix("/main.rs")
                        .is_some_and(|name| !name.contains('/'))
                })
                .map(|file| (*kind, file.clone())),
        );
    }
    found
}
