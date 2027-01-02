mod batch;

use std::path::Path;

use arch_engine_capture::git::GitState;
use arch_engine_capture::manifest::with_manifest_reads;
use arch_engine_engine::to_engine_snapshot;
use arch_engine_evidence::{self as evidence, Demand, Inputs, SourceArgs};
use arch_engine_query::{BatchStore, QueryResult};
use arch_engine_types::{Config, Snapshot};
use serde::Serialize;
use serde_json::Value;

use crate::args::{OptionKind, parse_args};
use crate::inputs::{capture_context, load_head_inputs};
use crate::near::Near;
use crate::print_line;
use crate::query::{
    SourceHost, git_changes_from_state, git_history, history_limit, open_engine, read_code,
    read_query, read_source_args, same_resolved_git_revision, value_requests,
};
use crate::readings::Reading;

const HELP: &str = r#"{program} query — query captured code and measurements

  {program} query --repo . --base BASE --head HEAD --history @recent-churn.json
  {program} query --repo . --head HEAD --inputs inputs.json --query @coverage.json

--repo path             Repository or subfolder to capture
--head revision         Git revision, :staged or :working to capture
--query @file           Query JSON or JSON text over code and optional measurements
--inputs path           Checked head input manifest, including Istanbul coverage
--base revision         Include first-parent history from this base
--history @file         Run a history query (requires --base)
--history-limit count   Maximum first-parent commits (default 200)
--sources @file         JSON with data for sources, the same fields as a batch's capture:
                          historyMode, maxCommitFiles   how history is counted
                          tables                        rows of your own
                          llvmCov, jest                 coverage: path, root, revision
                          pythonCoverage                coverage.py's JSON: path, root, revision
                          pythonProfile                 py-spy's speedscope or raw text, as above
                          builds                        files named by builds: name, files, root,
                                                        folder, revision
                          tagDimensions                 dimensions of code tags
--batch -|@file         Evaluate a batch-1 request from stdin or a file
--help                  Print this help

The step near ranks what the steps before it selected by a text:
  [["files", "src/**/*.ts"], ["declarations"], ["near", "crop a box proportionally"], ["limit", 5]]
Instead of the text it takes an object with text, by ("meaning" or "words"), wait and as.
{meaning}

The code that was read is saved, and the next question about the same content doesn't parse it
again: reading is "new" or "stored". The files are in arch-engine/ below XDG_CACHE_HOME or ~/.cache.
ARCH_ENGINE_CACHE_MB is their limit in megabytes (default 2048); 0 saves nothing.

Batch build {build}
"#;

#[cfg(feature = "meaning")]
const MEANING: &str = "\
Ranking by meaning needs the model that `arch-engine model get` fetches; without it near ranks by
words and says so. If many vectors are missing it does the same, unless wait is true.
ARCH_ENGINE_MODEL names another folder with the model.";
#[cfg(not(feature = "meaning"))]
const MEANING: &str = "\
This program is built without search by meaning: near ranks by words and says so. The program
`arch-engine` has it.";

// @topic query-engine-evaluation
/// The help text. `program` is the name the command was started under.
pub fn help(program: &str) -> String {
    HELP.replace("{program}", program)
        .replace("{meaning}", MEANING)
        .replace("{build}", crate::BUILD_ID)
}

/// Opens the head a query names: a revision, `:staged` or `:working`. A state is only valid as head.
pub(super) fn open_head(repo: &Path, head: &str, base: Option<&str>) -> Result<GitState, String> {
    if base.is_some_and(|base| matches!(base, ":staged" | ":working")) {
        return Err("base must be a commit; :staged and :working are only valid as head.".into());
    }
    GitState::open(repo, head).map_err(|error| error.to_string())
}

/// Supplies evidence sources from the head a query opened.
pub(super) fn source_host(
    args: SourceArgs,
    repo: &Path,
    base: Option<&str>,
    state: &GitState,
    history_limit: u32,
) -> SourceHost {
    let head = state.commit().ok_or(state.kind().as_str());
    SourceHost::new(args, Some(repo), base, head, history_limit)
}

/// Reads a commit named as base.
pub(super) fn read_commit(repo: &Path, rev: &str, config: &Config) -> Result<Snapshot, String> {
    GitState::open(repo, rev)
        .and_then(|state| state.read(config))
        .map_err(|error| error.to_string())
}

/// The answer to a single query as it is printed.
#[derive(Serialize)]
struct Reply {
    /// Left out when the query needs no code.
    #[serde(skip_serializing_if = "Option::is_none")]
    reading: Option<Reading>,
    #[serde(flatten)]
    result: QueryResult,
}

fn query_snapshot(
    repo: &Path,
    base: Option<&str>,
    head: &str,
    query: &Value,
    history_limit: u32,
    inputs_path: Option<&str>,
    sources: SourceArgs,
) -> Result<Reply, String> {
    let config = Config::default();
    let state = open_head(repo, head, base)?;
    let sources = source_host(sources, repo, base, &state, history_limit);
    let head = state.read(&config).map_err(|error| error.to_string())?;
    let snapshot = to_engine_snapshot(&head, &config);
    let demand = Demand::for_queries([query]);
    let history = match base.filter(|_| demand.history_with_base()) {
        Some(base) => Some(git_history(
            repo,
            base,
            sources.commit("history")?,
            history_limit,
        )?),
        None => None,
    };
    if inputs_path.is_some() {
        sources.commit("coverage")?;
    }
    let context = capture_context(&head, Some("head"), false, inputs_path.is_some());
    let loaded = load_head_inputs(inputs_path, &context)?;
    let changed_base = history
        .as_ref()
        .and_then(|(data, _)| data.base.as_deref())
        .or(base)
        .filter(|_| demand.changes())
        .map(|base| read_commit(repo, base, &config))
        .transpose()?;
    let changed = changed_base
        .filter(|base| {
            !same_resolved_git_revision(base.revision.as_deref(), Some(state.revision()))
        })
        .map(|base| git_changes_from_state(repo, &state, &base, &head))
        .transpose()?;
    let inputs = Inputs {
        history: history
            .as_ref()
            .map(|(data, prefix)| (data, prefix.as_str())),
        measured: Some(&loaded.measured),
        runtime: loaded.runtime.as_ref(),
        changed: changed.as_deref(),
        extra: Some(sources.extra()),
    };
    let files_only = arch_engine_query::files_only(&evidence::families(), query)
        .map_err(|error| format!("{}: {}", error.code, error.message))?;
    let (code, reading) = if files_only && inputs_path.is_none() && !demand.code() {
        (Vec::new(), None)
    } else {
        let (code, reading) = read_code(&snapshot, None, "full", value_requests([query]));
        (code, Some(reading))
    };
    let near = Near::for_queries([query]);
    let ranker = near.as_ref().map(|near| near.ranker(&snapshot.files));
    let engine = open_engine(&snapshot, code, &demand, inputs, |_, error| Err(error))?;
    let mut store = BatchStore::new(&engine);
    if let Some(ranker) = ranker.as_deref() {
        store = store.with_ranker(ranker);
    }
    let (result, _) = store
        .run(query)
        .map_err(|error| format!("{}: {}", error.code, error.message))?;
    // The program ends after this answer, and freeing the graph would only delay that.
    std::mem::forget(store);
    std::mem::forget(engine);
    Ok(Reply { reading, result })
}

// @topic query-engine-evaluation
/// Runs the command on the arguments after its name and prints the answer. The error is the
/// message to stop with. TypeScript needs the large stack of `arch_engine_tsrs::with_ts_stack`.
pub fn run(program: &str, args: &[String]) -> Result<(), String> {
    with_manifest_reads(|| run_cli(program, args))
}

fn run_cli(program: &str, args: &[String]) -> Result<(), String> {
    if args
        .iter()
        .any(|arg| arg == "--batch" || arg.starts_with("--batch="))
    {
        return batch::run(program, args);
    }
    use OptionKind::{Boolean, String as Text};
    let args = parse_args(
        args,
        &[
            ("repo", Text),
            ("base", Text),
            ("head", Text),
            ("history", Text),
            ("query", Text),
            ("inputs", Text),
            ("sources", Text),
            ("history-limit", Text),
            ("help", Boolean),
        ],
    )?;
    if args.flag("help") {
        print_line(&help(program));
        return Ok(());
    }
    for key in [
        "repo", "base", "head", "query", "history", "inputs", "sources",
    ] {
        if args.value(key).is_some_and(|s| s.trim().is_empty()) {
            return Err(format!("--{key} needs a value."));
        }
    }
    let repo = args.value("repo").ok_or("--repo is required.")?;
    let head = args.value("head").ok_or("--head is required.")?;
    let base = args.value("base");
    let recipe = match (args.value("history"), args.value("query")) {
        (Some(_), None) if base.is_none() => return Err("--base is required.".into()),
        (Some(recipe), None) | (None, Some(recipe)) => recipe,
        _ => return Err("Supply exactly one of --query or --history.".into()),
    };
    let reply = query_snapshot(
        Path::new(repo),
        base,
        head,
        &read_query(recipe)?,
        history_limit(&args)?,
        args.value("inputs"),
        read_source_args(args.value("sources"))?,
    )?;
    let output = serde_json::to_string_pretty(&reply).map_err(|error| error.to_string())?;
    print_line(&output);
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::process::Command;

    use tempfile::tempdir;

    use super::*;
    use crate::query::git_changes;

    fn git(repo: &Path, args: &[&str]) -> String {
        let output = Command::new("git")
            .arg("-C")
            .arg(repo)
            .args(["-c", "user.name=fixture"])
            .args(["-c", "user.email=fixture@example.invalid"])
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    }

    fn commit(repo: &Path) -> String {
        git(repo, &["add", "-A"]);
        git(repo, &["commit", "-qm", "fixture"]);
        git(repo, &["rev-parse", "HEAD"])
    }

    #[test]
    fn subfolder_changes_distinguish_checkout_renames_from_local_names() {
        let temp = tempdir().unwrap();
        let repo = temp.path();
        let sub = repo.join("sub");
        git(repo, &["init", "-q"]);
        fs::create_dir(&sub).unwrap();
        fs::write(repo.join("old.ts"), "export const root = 1;\n").unwrap();
        fs::write(sub.join("old.ts"), "export const local = 2;\n").unwrap();
        fs::write(sub.join("a.ts"), "export const local = 1;\n").unwrap();
        fs::write(sub.join("b.ts"), "export function moved() { return 3; }\n").unwrap();
        let base = commit(repo);
        git(repo, &["mv", "old.ts", "a.ts"]);
        git(repo, &["mv", "sub/b.ts", "sub/c.ts"]);
        fs::write(sub.join("a.ts"), "export const local = 2;\n").unwrap();
        let config = Config::default();
        let base = read_commit(&sub, &base, &config).unwrap();
        let head = read_commit(&sub, &commit(repo), &config).unwrap();
        for relative in ["false", "true"] {
            git(repo, &["config", "diff.relative", relative]);
            let changes = git_changes(&sub, &base, &head).unwrap();
            assert_eq!(changes.len(), 1);
            assert_eq!(changes[0].path, "a.ts");
            assert_eq!(changes[0].added, [1]);
        }
    }

    #[test]
    fn subfolder_query_keeps_new_files_from_top_level_git_history_paths() {
        let temp = tempdir().unwrap();
        let repo = temp.path();
        git(repo, &["init", "-q", "-b", "main"]);
        git(repo, &["config", "diff.relative", "true"]);
        fs::create_dir_all(repo.join("sub/dir/src")).unwrap();
        fs::write(repo.join("sub/dir/src/kept.ts"), "export const n = 1;\n").unwrap();
        fs::write(repo.join("sub/dir/tsconfig.json"), "{}").unwrap();
        let base = commit(repo);
        fs::write(repo.join("sub/dir/src/kept.ts"), "export const n = 2;\n").unwrap();
        fs::write(repo.join("sub/dir/src/new.ts"), "export const added = 3;\n").unwrap();
        let head = commit(repo);
        let query = serde_json::from_str(include_str!(
            "../../../arch-engine-evidence/testdata/history-06/recent-churn.json"
        ))
        .unwrap();
        let result = query_snapshot(
            &repo.join("sub/dir"),
            Some(&base),
            &head,
            &query,
            200,
            None,
            SourceArgs::default(),
        )
        .unwrap()
        .result;
        let files: Vec<&str> = result
            .items
            .iter()
            .map(|item| item.location.file.as_str())
            .collect();
        assert_eq!(files, ["src/new.ts"]);
        assert_eq!(result.items[0].id, "repository:file:src/new.ts");
        let churn: Vec<(String, f64)> = result
            .items
            .iter()
            .map(|item| {
                (
                    item.location.file.clone(),
                    item.attrs.as_ref().unwrap()["churn"].as_f64().unwrap(),
                )
            })
            .collect();
        assert_eq!(churn, [("src/new.ts".to_string(), 1.0)]);
    }
}
