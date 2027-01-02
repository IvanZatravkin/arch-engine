mod collect;
mod plan;
mod request;
mod state;
mod texts;

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::Path;
use std::time::Instant;

use arch_engine_engine::to_engine_snapshot;
use arch_engine_evidence::{self as evidence, Demand, Inputs, SourceArgs};
use arch_engine_facts::util::assert_path;
use arch_engine_query::{BatchStore, batch_collection};
use arch_engine_types::graph::ProviderOutput;
use arch_engine_types::graph::rank::Ranker;
use arch_engine_types::{Config, EngineSnapshot};
use serde::Serialize;

use super::{open_head, read_commit, source_host};
use crate::args::{OptionKind, parse_args};
use crate::inputs::{capture_context, load_head_inputs};
use crate::near::Near;
use crate::query::{
    DEFAULT_HISTORY_LIMIT, QUERY_MAX_BYTES, git_changes_from_state, git_history, open_engine,
    same_resolved_git_revision,
};
use crate::readings::Reading;
use request::{Question, Request, Usage};
use state::StateReply;

const BUILD: &str = crate::BUILD_ID;

#[derive(Serialize)]
struct Answer<'a> {
    id: &'a str,
    counts: Vec<usize>,
    #[serde(flatten)]
    result: arch_engine_query::QueryResult,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Reply<'a> {
    version: &'static str,
    build: &'static str,
    /// Left out when the plan has no saved reading.
    #[serde(skip_serializing_if = "Option::is_none")]
    reading: Option<Reading>,
    snapshot: String,
    state: StateReply,
    #[serde(skip_serializing_if = "Option::is_none")]
    texts: Option<BTreeMap<String, Option<String>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    renames: Option<BTreeMap<String, String>>,
    plan: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    plan_reason: Option<String>,
    results: Vec<Answer<'a>>,
    errors: [String; 0],
    exit: u8,
}

struct ViewGroup {
    kinds: Vec<&'static str>,
    demand: Demand,
    questions: Vec<usize>,
    code: bool,
    plan: plan::GroupPlan,
}

pub(super) fn run(program: &str, args: &[String]) -> Result<(), String> {
    let started = Instant::now();
    phase("start", started);
    let parsed = parse_args(args, &[("batch", OptionKind::String)])?;
    if parsed.values("batch").len() != 1 || args.iter().any(|arg| arg == "--") {
        return Err("--batch cannot be repeated or combined with other options.".into());
    }
    let raw = read_input(parsed.value("batch").ok_or("--batch needs '-' or @file.")?)?;
    let mut request: Request =
        serde_json::from_slice(&raw).map_err(|e| format!("Invalid batch JSON: {e}"))?;
    let sources = std::mem::take(&mut request.capture.sources);
    let result = execute(program, &request, sources, started)?;
    phase("free", started);
    let output = serde_json::to_string(&result).map_err(|error| error.to_string())?;
    phase("write", started);
    let mut stdout = std::io::stdout().lock();
    writeln!(stdout, "{output}").map_err(|error| error.to_string())?;
    stdout.flush().map_err(|error| error.to_string())?;
    phase("end", started);
    Ok(())
}

fn read_input(source: &str) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    if source == "-" {
        std::io::stdin()
            .take(QUERY_MAX_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("Cannot read batch input: {error}"))?;
    } else if let Some(path) = source.strip_prefix('@') {
        if path.is_empty() {
            return Err("A batch file path must follow '@'.".into());
        }
        let metadata = std::fs::metadata(path)
            .map_err(|error| format!("Cannot read batch input {path}: {error}"))?;
        if !metadata.is_file() {
            return Err(format!(
                "Cannot read batch input {path}: not a regular file"
            ));
        }
        if metadata.len() > QUERY_MAX_BYTES {
            return Err("Batch input exceeds the 1048576 byte cap.".into());
        }
        std::fs::File::open(path)
            .and_then(|file| file.take(QUERY_MAX_BYTES + 1).read_to_end(&mut bytes))
            .map_err(|error| format!("Cannot read batch input {path}: {error}"))?;
    } else {
        return Err("--batch needs '-' or @file.".into());
    }
    if bytes.len() as u64 > QUERY_MAX_BYTES {
        return Err("Batch input exceeds the 1048576 byte cap.".into());
    }
    Ok(bytes)
}

// Keep the standalone file inventory and the evidence sources visible to each
// query. Asking for code suppresses repository rows for the corresponding modules.
fn view_groups(program: &str, request: &Request) -> Result<Vec<ViewGroup>, String> {
    if request.version != "batch-1" || request.build != BUILD {
        return Err(format!(
            "Expected batch-1 and the build printed by {program} query --help."
        ));
    }
    let capture = &request.capture;
    if [&capture.repo, &capture.head]
        .into_iter()
        .chain(capture.base.iter())
        .chain(capture.inputs.iter())
        .chain(capture.project.iter())
        .any(|s| s.trim().is_empty())
        || !(1..=10000).contains(&capture.history_limit.unwrap_or(DEFAULT_HISTORY_LIMIT))
    {
        return Err("Capture values must be nonblank and historyLimit must be 1 to 10000.".into());
    }
    if let Some(project) = capture.project.as_deref() {
        assert_path(project)?;
    }
    if capture
        .texts
        .iter()
        .flatten()
        .any(|glob| glob.trim().is_empty())
    {
        return Err("texts must be nonblank globs.".into());
    }
    if request.questions.is_empty() {
        return Err("Supply at least one question.".into());
    }
    let mut ids = std::collections::HashSet::new();
    let families = evidence::families();
    let mut groups: Vec<ViewGroup> = Vec::new();
    for (index, question) in request.questions.iter().enumerate() {
        let Question {
            id,
            query,
            usage: Usage::Search,
        } = question;
        if id.trim().is_empty() || !ids.insert(id) {
            return Err(format!(
                "Question {} needs a unique nonblank id.",
                index + 1
            ));
        }
        let invalid = |error: arch_engine_query::QueryError| {
            format!("{id}: {}: {}", error.code, error.message)
        };
        let mut kinds: Vec<_> = arch_engine_query::requested_families(&families, query)
            .map_err(invalid)?
            .into_iter()
            .map(|family| family.kind)
            .collect();
        kinds.sort_unstable();
        kinds.dedup();
        let demand = Demand::for_queries([query]);
        let files_only = plan::files_only(&families, &demand, query).map_err(invalid)?;
        let code = capture.inputs.is_some() || demand.code() || !files_only;
        let collection = batch_collection(&families, query).map_err(invalid)?;
        let inputs_forced = files_only && !demand.code() && capture.inputs.is_some();
        if let Some(group) = groups
            .iter_mut()
            .find(|g| g.code == code && g.kinds == kinds)
        {
            group.questions.push(index);
            group.plan.record(id, code, inputs_forced, collection);
        } else {
            let mut group_plan = plan::GroupPlan::default();
            group_plan.record(id, code, inputs_forced, collection);
            groups.push(ViewGroup {
                kinds,
                demand,
                questions: vec![index],
                code,
                plan: group_plan,
            });
        }
    }
    Ok(groups)
}

fn execute<'a>(
    program: &str,
    request: &'a Request,
    sources: SourceArgs,
    started: Instant,
) -> Result<Reply<'a>, String> {
    let groups = view_groups(program, request)?;
    let capture = &request.capture;
    let repo = Path::new(&capture.repo);
    let config = Config::default();
    let state = open_head(repo, &capture.head, capture.base.as_deref())?;
    let base = capture.base.as_deref();
    let history_limit = capture.history_limit.unwrap_or(DEFAULT_HISTORY_LIMIT);
    let sources = source_host(sources, repo, base, &state, history_limit);
    let needs_history = groups.iter().any(|group| group.demand.history_with_base());
    if base.is_some() && needs_history {
        sources.commit("history")?;
    }
    if capture.inputs.is_some() {
        sources.commit("coverage")?;
    }
    let renames = capture
        .renames_from
        .as_deref()
        .map(|base| state::renames(&state, repo, base))
        .transpose()?;
    let head = state.read(&config).map_err(|error| error.to_string())?;
    let snapshot = to_engine_snapshot(&head, &config);
    let needs_changes = groups.iter().any(|group| group.demand.changes());
    let history = match base.filter(|_| needs_history) {
        Some(base) => Some(git_history(
            repo,
            base,
            sources.commit("history")?,
            history_limit,
        )?),
        None => None,
    };
    let context = capture_context(&head, Some("head"), false, capture.inputs.is_some());
    let loaded = load_head_inputs(capture.inputs.as_deref(), &context)?;
    let changed_base = history
        .as_ref()
        .and_then(|(data, _)| data.base.as_deref())
        .or(capture.base.as_deref())
        .filter(|_| needs_changes)
        .map(|base| read_commit(repo, base, &config))
        .transpose()?;
    let changed = changed_base
        .filter(|base| {
            !same_resolved_git_revision(base.revision.as_deref(), Some(state.revision()))
        })
        .map(|base| git_changes_from_state(repo, &state, &base, &head))
        .transpose()?;
    phase("capture", started);
    let decision = plan::choose_plan(&groups, capture.inputs.is_some());
    let project = capture.project.as_deref();
    let (code, reading) = collect::code(&snapshot, project, &groups, &decision);
    let near = Near::for_queries(request.questions.iter().map(|question| &question.query));
    let ranker = near.as_ref().map(|near| near.ranker(&snapshot.files));
    phase("load", started);
    let inputs = Inputs {
        history: history
            .as_ref()
            .map(|(data, prefix)| (data, prefix.as_str())),
        measured: Some(&loaded.measured),
        runtime: loaded.runtime.as_ref(),
        changed: changed.as_deref(),
        extra: Some(sources.extra()),
    };
    let results = answers(
        &request.questions,
        &snapshot,
        groups,
        code,
        inputs,
        ranker.as_deref(),
        started,
    )?;
    Ok(Reply {
        version: "batch-1",
        build: BUILD,
        reading,
        snapshot: state.revision().to_string(),
        state: StateReply::of(&state),
        texts: capture
            .texts
            .as_deref()
            .map(|globs| texts::matching_texts(&head, globs)),
        renames,
        plan: decision.plan,
        plan_reason: decision.reason,
        results,
        errors: [],
        exit: 0,
    })
}

fn answers<'a>(
    questions: &'a [Question],
    snapshot: &EngineSnapshot,
    groups: Vec<ViewGroup>,
    mut code: Vec<ProviderOutput>,
    inputs: Inputs<'_>,
    ranker: Option<&dyn Ranker>,
    started: Instant,
) -> Result<Vec<Answer<'a>>, String> {
    let mut code_views = groups.iter().filter(|group| group.code).count();
    let mut results: Vec<_> = (0..questions.len()).map(|_| None).collect();
    let mut groups = groups.into_iter().peekable();
    while let Some(group) = groups.next() {
        let view_code = if group.code {
            code_views -= 1;
            if code_views == 0 {
                std::mem::take(&mut code)
            } else {
                code.clone()
            }
        } else {
            Vec::new()
        };
        let view_inputs = Inputs {
            history: inputs.history.filter(|_| group.demand.history_with_base()),
            changed: inputs.changed.filter(|_| group.demand.changes()),
            measured: inputs.measured,
            runtime: inputs.runtime,
            extra: inputs.extra,
        };
        let engine = open_engine(
            snapshot,
            view_code,
            &group.demand,
            view_inputs,
            |_, error| Err(error),
        )?;
        let mut store = BatchStore::new(&engine);
        if let Some(ranker) = ranker {
            store = store.with_ranker(ranker);
        }
        phase("open", started);
        for index in group.questions {
            let q = &questions[index];
            let (result, counts) = store
                .run(&q.query)
                .map_err(|e| format!("{}: {}: {}", q.id, e.code, e.message))?;
            results[index] = Some(Answer {
                id: &q.id,
                counts,
                result,
            });
        }
        phase("answer", started);
        if groups.peek().is_some() {
            drop(store);
            drop(engine);
        } else {
            // The program ends after its answers, and freeing the last graph would only delay that.
            std::mem::forget(store);
            std::mem::forget(engine);
        }
        phase("free", started);
    }
    results
        .into_iter()
        .collect::<Option<_>>()
        .ok_or_else(|| "Incomplete batch.".into())
}

fn phase(name: &str, started: Instant) {
    if std::env::var("ARCH_ENGINE_BATCH_TIMINGS").as_deref() == Ok("1") {
        let us = if name == "start" {
            0
        } else {
            started.elapsed().as_micros()
        };
        eprintln!("batch {name} {us}");
    }
}
