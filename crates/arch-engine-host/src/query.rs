mod changes;
mod host;

pub use changes::{changed_file, git_changes, git_changes_from_state};
pub use host::{SourceHost, read_source_args};

use std::io::Read;
use std::path::Path;

use arch_engine_capture::git::GitCaptureError;
use arch_engine_capture::git_history::{plan_history, read_git_history_connector};
use arch_engine_collect::options::{CollectOptions, EnabledParsers};
use arch_engine_collect::providers::code_outputs;
use arch_engine_collect::ts_scope::with_query_compiler;
use arch_engine_engine::graph::Engine;
use arch_engine_evidence::{self as evidence, Demand, Inputs};
use arch_engine_facts::workspace::model::HistoryData;
use arch_engine_types::graph::{ProviderOutput, ValueRequest};
use arch_engine_types::languages::{Collector, language_registry};
use arch_engine_types::{Config, EngineSnapshot};
use serde_json::Value;

use crate::args::ParsedArgs;
use crate::readings::{self, Key, Reading};

pub(crate) const QUERY_MAX_BYTES: u64 = 1024 * 1024;
pub(crate) const DEFAULT_HISTORY_LIMIT: u32 = 200;

// @topic query-engine-evaluation
pub fn enabled_parsers() -> EnabledParsers {
    EnabledParsers {
        rust: true,
        wgsl: true,
        tree_sitter: language_registry()
            .iter()
            .filter(|entry| entry.collector == Collector::TreeSitter)
            .map(|entry| entry.id.to_string())
            .collect(),
        ..EnabledParsers::default()
    }
}

// @topic saved-readings
/// The code of a snapshot, from the saved reading of the same content if there is one.
/// A `plan` other than `full` reads only the imports of TypeScript, beside the `values`.
pub(crate) fn read_code(
    snapshot: &EngineSnapshot,
    project: Option<&str>,
    plan: &str,
    values: Vec<ValueRequest>,
) -> (Vec<ProviderOutput>, Reading) {
    let key = Key::new(snapshot, project, plan, &values);
    // A full reading holds every import, so it answers a question about imports alone.
    let wider =
        (plan != "full" && values.is_empty()).then(|| Key::new(snapshot, project, "full", &[]));
    readings::code(&key, wider.as_ref(), || {
        with_query_compiler(snapshot, project, |compiler| {
            let compiler = if plan == "full" {
                compiler
            } else {
                compiler.imports_only()
            };
            let options = CollectOptions {
                parsers: enabled_parsers(),
                values,
                ..CollectOptions::default()
            };
            code_outputs(None, &compiler, Some(&options))
        })
    })
}

// @topic query-engine-evaluation
pub fn open_engine<E>(
    snapshot: &EngineSnapshot,
    mut code: Vec<ProviderOutput>,
    demand: &Demand,
    inputs: Inputs<'_>,
    failed: impl Fn(&str, String) -> Result<ProviderOutput, E>,
) -> Result<Engine, E> {
    let outputs = demand
        .collect(snapshot, &code, inputs)
        .map(|(name, result)| result.or_else(|error| failed(name, error)))
        .collect::<Result<Vec<_>, _>>()?;
    code.extend(outputs);
    Ok(evidence::engine(snapshot, code))
}

// @topic query-engine-evaluation
pub fn value_requests<'a>(
    queries: impl IntoIterator<Item = &'a Value>,
) -> Vec<arch_engine_types::graph::ValueRequest> {
    let families = evidence::families();
    let mut requests = Vec::new();
    let mut external_jsx = false;
    for query in queries {
        external_jsx |= Demand::for_queries([query]).requests_kind("external-jsx");
        // As for needs_project, evaluation owns invalid recipe diagnostics.
        let Ok(collection) = arch_engine_query::batch_collection(&families, query) else {
            continue;
        };
        requests.extend(collection.values);
        external_jsx |= collection.external_jsx;
    }
    if external_jsx {
        requests.push(arch_engine_types::graph::ValueRequest {
            query: arch_engine_types::graph::ValueQuery::ExternalJsx,
            globs: None,
        });
    }
    requests
}

// @topic git-revision-capture
pub fn same_resolved_git_revision(base: Option<&str>, head: Option<&str>) -> bool {
    matches!((base, head), (Some(base), Some(head)) if base == head)
}

// @topic git-history-parsing
pub fn history_limit(args: &ParsedArgs) -> Result<u32, String> {
    if args.flag("history-limit") && args.non_empty("history-limit").is_none() {
        return Err("--history-limit needs a count from 1 to 10000.".to_string());
    }
    let Some(value) = args.non_empty("history-limit") else {
        return Ok(DEFAULT_HISTORY_LIMIT);
    };
    value
        .parse::<u32>()
        .ok()
        .filter(|count| (1..=10000).contains(count))
        .ok_or_else(|| "--history-limit must be an integer from 1 to 10000.".to_string())
}

// @topic query-engine-evaluation
pub fn read_query(input: &str) -> Result<Value, String> {
    read_json(input, "query")
}

fn read_json(input: &str, noun: &str) -> Result<Value, String> {
    serde_json::from_str(&read_text(input, noun)?)
        .map_err(|error| format!("Invalid {noun} JSON: {error}"))
}

/// Reads an option given as JSON text or `@file`. `noun` names it in errors.
fn read_text(input: &str, noun: &str) -> Result<String, String> {
    let title = format!("{}{}", noun[..1].to_ascii_uppercase(), &noun[1..]);
    Ok(if let Some(path) = input.strip_prefix('@') {
        if path.is_empty() {
            return Err(format!("A {noun} file path must follow '@'."));
        }
        let meta = std::fs::metadata(path)
            .map_err(|error| format!("Cannot read {noun} {path}: {error}"))?;
        if !meta.is_file() {
            return Err(format!("Cannot read {noun} {path}: not a regular file"));
        }
        if meta.len() > QUERY_MAX_BYTES {
            return Err(format!("{title} {path} exceeds the 1048576 byte cap"));
        }
        let mut bytes = Vec::new();
        std::fs::File::open(path)
            .map_err(|error| format!("Cannot read {noun} {path}: {error}"))?
            .take(QUERY_MAX_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("Cannot read {noun} {path}: {error}"))?;
        if bytes.len() as u64 > QUERY_MAX_BYTES {
            return Err(format!("{title} {path} exceeds the 1048576 byte cap"));
        }
        String::from_utf8(bytes).map_err(|error| format!("{title} {path} is not UTF-8: {error}"))?
    } else {
        if input.len() as u64 > QUERY_MAX_BYTES {
            return Err(format!("{title} exceeds the 1048576 byte cap"));
        }
        input.to_string()
    })
}

// @topic git-revision-capture
/// The folder of `repo` inside its checkout, empty or ending in `/`.
pub fn git_prefix(repo: &Path) -> Result<String, String> {
    arch_engine_capture::git::git_prefix(repo).map_err(git_error)
}

// @topic git-history-parsing
pub fn git_history(
    repo: &Path,
    base: &str,
    head: &str,
    limit: u32,
) -> Result<(HistoryData, String), String> {
    let prefix = git_prefix(repo)?;
    let plan = plan_history(repo, base, head, f64::from(limit), 80.0)?;
    let history =
        read_git_history_connector(plan, &Config::default(), None, &mut |_, _, _| {}, None)?
            .facts
            .ok_or("Git history returned no facts.")?;
    Ok((history, prefix))
}

// @topic git-revision-capture
pub fn git_error(error: GitCaptureError) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::value_requests;
    use arch_engine_types::graph::ValueQuery;
    use serde_json::json;

    #[test]
    fn value_requests_include_external_jsx_for_extension_and_jsx_sites_only() {
        let has_external_jsx = |q| {
            value_requests([&q])
                .iter()
                .any(|req| req.query == ValueQuery::ExternalJsx)
        };
        assert!(has_external_jsx(
            json!([["extensions", {"kind": "external-jsx"}]])
        ));
        assert!(has_external_jsx(json!([["sites", {"kind": "jsx"}]])));
        assert!(has_external_jsx(json!([
            ["files", "src/**/*.tsx"],
            ["sites", {}]
        ])));
        assert!(!has_external_jsx(json!([
            ["files", "**/*.ts"],
            ["cycles", {}]
        ])));
        assert!(!has_external_jsx(json!([["files", "**/*.ts"], ["links"]])));
    }
}
