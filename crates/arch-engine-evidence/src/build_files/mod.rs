//! Files of a build.

mod lists;
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, BTreeSet, HashSet};

use arch_engine_engine::graph::limits::listed_files;
use arch_engine_facts::connectors::exports::nonblank;
use arch_engine_types::EngineEntity;
use arch_engine_types::graph::ProviderOutput;
use arch_engine_types::graph::attach::{Family, JoinKey};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::{Capture, Extra, Host, Needs, Source, file_location, gap};

const ROWS: Family = Family {
    kind: "build-by-file",
    provider: "build-files",
    key: JoinKey::File,
    link_roles: &[],
};
pub(super) const NEEDS: Needs = Needs {
    history: false,
    changes: false,
    measurements: false,
    code: true,
    on_request: true,
};
pub(super) const SOURCE: Source = Source {
    families: &[ROWS],
    collect,
};

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuildInput {
    #[serde(deserialize_with = "nonblank")]
    pub name: String,
    pub files: Vec<String>,
    #[serde(deserialize_with = "nonblank")]
    pub root: String,
    #[serde(default)]
    pub folder: String,
    #[serde(deserialize_with = "nonblank")]
    pub revision: String,
}

// @topic external-input-connectors
/// Names are unique and unreserved; roots are absolute and builds name at least one list.
#[derive(Clone, Debug, Deserialize)]
#[serde(try_from = "Vec<BuildInput>")]
pub struct Builds(Vec<BuildInput>);

impl TryFrom<Vec<BuildInput>> for Builds {
    type Error = String;
    fn try_from(builds: Vec<BuildInput>) -> Result<Self, String> {
        for (at, build) in builds.iter().enumerate() {
            let taken = ["joinKey", "buildCount"].contains(&build.name.as_str());
            if build.name.trim().is_empty()
                || taken
                || builds[..at].iter().any(|b| b.name == build.name)
            {
                return Err(
                    "Build names must be unique, non-empty, and not joinKey or buildCount.".into(),
                );
            }
            if build.files.is_empty() {
                return Err(format!(
                    "Build {} must name at least one dependency list.",
                    build.name
                ));
            }
            if lists::root(&build.root).is_none() {
                return Err(format!(
                    "Build {} root must be an absolute path.",
                    build.name
                ));
            }
        }
        Ok(Self(builds))
    }
}

fn collect(capture: &Capture<'_>) -> Result<Option<ProviderOutput>, String> {
    let Some(Extra { args, host }) = capture.inputs.extra else {
        return Ok(None);
    };
    let Some(builds) = args.builds.as_ref().filter(|_| capture.requests(&ROWS)) else {
        return Ok(None);
    };
    let mut output = ProviderOutput {
        provider: ROWS.provider.into(),
        ..Default::default()
    };
    let repository: HashSet<_> = listed_files(capture.head).into_iter().collect();
    let mut measured = Vec::new();
    let mut paths = BTreeMap::<String, BTreeSet<String>>::new();
    for build in &builds.0 {
        if capture.head.revision.as_deref() != Some(build.revision.as_str()) {
            let head = capture
                .head
                .revision
                .as_deref()
                .unwrap_or("no captured revision");
            gap(
                &mut output,
                &[ROWS],
                None,
                None,
                format!(
                    "Build {} revision {} does not match captured head revision {}.",
                    build.name, build.revision, head
                ),
            );
            continue;
        }
        let Some(root) = lists::root(&build.root) else {
            gap(
                &mut output,
                &[ROWS],
                None,
                None,
                format!("Build {} has an invalid absolute root.", build.name),
            );
            continue;
        };
        let (raw_paths, unread) = match listed(host, build) {
            Ok(found) => found,
            Err(detail) => {
                gap(&mut output, &[ROWS], None, None, detail);
                continue;
            }
        };
        let mut invalid = BTreeSet::new();
        let mut known = BTreeSet::new();
        for raw in raw_paths {
            match lists::resolve(&raw, &root, &build.folder) {
                Ok(path) if repository.contains(path.as_str()) => {
                    known.insert(path);
                }
                Ok(path) => {
                    invalid.insert(path);
                }
                Err(path) => {
                    invalid.insert(path);
                }
            }
        }
        if !invalid.is_empty() {
            let examples = invalid
                .iter()
                .take(3)
                .cloned()
                .collect::<Vec<_>>()
                .join(", ");
            gap(
                &mut output,
                &[ROWS],
                None,
                None,
                format!(
                    "Build {} lists {} paths outside the root or unknown to the repository; examples: {}.",
                    build.name,
                    invalid.len(),
                    examples
                ),
            );
        }
        let name = &build.name;
        if unread > 0 {
            let detail = format!(
                "Build {name}: {unread} lines of its dependency lists were not understood. Files that they name may be missing from the answer."
            );
            gap(&mut output, &[ROWS], None, None, detail);
        }
        if known.is_empty() {
            let detail = format!(
                "Build {name} was not measured: its dependency lists name no file of the repository."
            );
            gap(&mut output, &[ROWS], None, None, detail);
            continue;
        }
        for path in known {
            paths.entry(path).or_default().insert(build.name.clone());
        }
        measured.push(build.name.clone());
    }
    if !measured.is_empty() {
        output.collected.insert(ROWS.kind.into());
    }
    for (path, members) in paths {
        output.entities.push(file_row(&path, &measured, &members));
    }
    Ok((!builds.0.is_empty()).then_some(output))
}

/// The paths that a build's lists name, and the number of lines not understood.
fn listed(host: &dyn Host, build: &BuildInput) -> Result<(BTreeSet<String>, usize), String> {
    let (mut paths, mut unread) = (BTreeSet::new(), 0);
    let mut failures = Vec::new();
    for list in &build.files {
        match host.measured_text(list) {
            Ok(text) => unread += lists::parse(&text, &mut paths),
            Err(error) => failures.push(format!("{list}: {error}")),
        }
    }
    if failures.is_empty() {
        return Ok((paths, unread));
    }
    Err(format!(
        "Build {} could not be read from its dependency lists: {}.",
        build.name,
        failures.join("; ")
    ))
}

fn file_row(path: &str, measured: &[String], members: &BTreeSet<String>) -> EngineEntity {
    let mut attrs = Map::from_iter([("joinKey".into(), json!(path))]);
    for name in measured {
        attrs.insert(name.clone(), Value::Bool(members.contains(name)));
    }
    attrs.insert("buildCount".into(), json!(members.len()));
    EngineEntity {
        id: format!("{}:{path}", ROWS.kind),
        provider: ROWS.provider.into(),
        kind: "extension".into(),
        subkind: Some(ROWS.kind.into()),
        name: Some(path.into()),
        qualified_name: None,
        exported: None,
        location: file_location(Some(path)),
        certainty: "measured".into(),
        text: None,
        attrs: Some(Value::Object(attrs)),
    }
}
