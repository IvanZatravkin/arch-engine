//! Measurements about captured code, as rows the query engine can select, join and attach.
//! @feature unified-query-engine-data-providers

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use arch_engine_engine::graph::Engine;
use arch_engine_engine::graph::limits::{limit, listed_files, locate, snapshot_facts};
use arch_engine_facts::connectors::exports::{CoverageInput, function_entity, last_line, nonblank};
use arch_engine_facts::connectors::model::ConnectorResult;
use arch_engine_facts::connectors::runtime::RuntimeInputFacts;
use arch_engine_facts::review_bundle::MeasuredInputs;
use arch_engine_facts::workspace::model::HistoryData;
use arch_engine_query::{referenced_families, requested_families};
use arch_engine_types::graph::attach::{Family, JoinKey};
use arch_engine_types::graph::{LimitScope, ProviderOutput};
use arch_engine_types::languages::Language;
use arch_engine_types::{EngineLocation, EngineSnapshot};
use serde::Deserialize;
use serde_json::Value;

// @topic line-diffing
pub struct ChangedFile {
    pub path: String,
    /// One-based head lines.
    pub added: Vec<u32>,
    /// Number of preceding head lines at each pure deletion.
    pub deletion_points: Vec<u32>,
    pub coarse: bool,
}

pub(crate) use arch_engine_types::graph::activity::activity_identities;
pub use arch_engine_types::graph::activity::{
    ActivityCommit, ActivityDelta, COMMIT_ID_PREFIX, HistoryMode, commit_entity_id,
};

// @topic external-input-connectors
/// Reads files and Git for the sources a query asks for.
pub trait Host {
    /// Refuses an uncommitted head, naming `what` was to be read at a commit.
    fn require_commit(&self, what: &str) -> Result<(), String>;
    /// The commits from base to head, oldest first. `None` without a base.
    fn commits(&self, mode: HistoryMode) -> Result<Option<&[ActivityCommit]>, String>;
    /// The JSON in a file the caller named. The error says why it can't be read.
    fn measured_json(&self, path: &str) -> Result<Rc<Value>, String>;
    /// The text in a file the caller named.
    fn measured_text(&self, path: &str) -> Result<Rc<str>, String>;
}

// @topic external-input-connectors
/// What sources read beyond the snapshot: the caller's arguments and the host that serves them.
#[derive(Clone, Copy)]
pub struct Extra<'a> {
    pub args: &'a SourceArgs,
    pub host: &'a dyn Host,
}

// @topic query-engine-evaluation
/// Only tests have a default: a command names every input, also those it can't supply.
#[cfg_attr(test, derive(Default))]
pub struct Inputs<'a> {
    pub history: Option<(&'a HistoryData, &'a str)>,
    pub measured: Option<&'a MeasuredInputs>,
    pub runtime: Option<&'a ConnectorResult<RuntimeInputFacts>>,
    pub changed: Option<&'a [ChangedFile]>,
    pub extra: Option<Extra<'a>>,
}

struct Capture<'a> {
    head: &'a EngineSnapshot,
    code: &'a [ProviderOutput],
    inputs: Inputs<'a>,
    /// `None` requests every family.
    demand: Option<&'a Demand>,
}

impl<'a> Capture<'a> {
    #[cfg(test)]
    fn of(head: &'a EngineSnapshot, code: &'a [ProviderOutput], inputs: Inputs<'a>) -> Self {
        Self {
            head,
            code,
            inputs,
            demand: None,
        }
    }

    fn requests(&self, family: &Family) -> bool {
        self.demand
            .is_none_or(|demand| demand.requests_kind(family.kind))
    }

    fn args(&self) -> Option<&'a SourceArgs> {
        self.inputs.extra.map(|extra| extra.args)
    }

    fn commits(&self) -> Result<Option<&'a [ActivityCommit]>, String> {
        let Some(Extra { args, host }) = self.inputs.extra else {
            return Ok(None);
        };
        host.commits(args.history_mode.unwrap_or_default())
    }

    fn has_commit(&self, key: &str) -> Result<bool, String> {
        let Some(sha) = key.strip_prefix(COMMIT_ID_PREFIX).filter(|s| !s.is_empty()) else {
            return Ok(false);
        };
        Ok(self
            .commits()?
            .is_some_and(|cs| cs.iter().any(|c| c.id == sha && !c.is_lineage_only())))
    }

    fn matches_revision<F>(&self, input: &ConnectorResult<F>) -> bool {
        let revision = &input.checks.revision;
        revision.status == "matched"
            && self.head.revision.is_some()
            && revision.expected_revision == self.head.revision
    }
}

fn file_location(file: Option<&str>) -> EngineLocation {
    EngineLocation {
        file: file.unwrap_or_default().into(),
        line: u32::from(file.is_some()),
        column: u32::from(file.is_some()),
        end_line: None,
        end_column: None,
    }
}

fn gap(
    output: &mut ProviderOutput,
    families: &[Family],
    path: Option<&str>,
    subject: Option<&str>,
    detail: String,
) {
    let paths = path.map(|file| vec![file.into()]);
    gap_in(output, families, paths, subject, detail);
}

fn gap_in(
    output: &mut ProviderOutput,
    families: &[Family],
    paths: Option<Vec<String>>,
    subject: Option<&str>,
    detail: String,
) {
    output.limit_scopes.insert(
        output.limits.len(),
        LimitScope {
            families: families.iter().map(|family| family.kind.into()).collect(),
            paths,
            subjects: subject.map(|id| vec![id.into()]),
        },
    );
    output
        .limits
        .push(limit(&output.provider, "not-collected", detail));
}

/// Replaces an empty answer of measurements by a limit if the capture holds no code of the language
/// they are about. A limit that is there already explains the empty answer.
fn explain_empty(
    capture: &Capture<'_>,
    family: Family,
    language: Language,
    output: &mut ProviderOutput,
) {
    let kind = family.kind;
    let mut limited = output.limit_scopes.values().flat_map(|s| &s.families);
    let mut rows = output.entities.iter();
    if !output.collected.contains(kind)
        || limited.any(|family| family == kind)
        || rows.any(|row| row.subkind.as_deref() == Some(kind))
    {
        return;
    }
    let language = language.entry();
    let mut code = capture.code.iter().flat_map(|p| &p.entities);
    if !code.any(|entity| entity.provider == language.id) {
        output.collected.remove(kind);
        let name = language.display_name;
        let detail = format!("No {name} code was captured, so {kind} has nothing to measure.");
        gap(output, &[family], None, None, detail);
    }
}

struct Source {
    families: &'static [Family],
    collect: fn(&Capture<'_>) -> Result<Option<ProviderOutput>, String>,
}

#[derive(Clone, Copy)]
struct Needs {
    history: bool,
    changes: bool,
    measurements: bool,
    code: bool,
    on_request: bool,
}

// Each line names a folder and, in brackets, the request fields that its source reads.
macro_rules! sources {
    ($($name:ident $(($($field:ident: $type:ty);+))?,)+) => {
        const SOURCES: &[(Source, Needs)] = &[$(($name::SOURCE, $name::NEEDS),)+];

        // @topic external-input-connectors
        /// What a caller supplies to sources. Every host reads the same JSON fields.
        #[derive(Default, Deserialize)]
        #[serde(deny_unknown_fields, rename_all = "camelCase")]
        pub struct SourceArgs {
            $($($(pub $field: Option<$type>,)+)?)+
        }
    }
}

mod activity;
mod build_files;
mod changed_functions;
mod coverage;
mod cpu;
mod discovery;
mod events;
mod frames;
mod gates;
mod history;
mod istanbul;
mod pairs;
mod python_profile;
mod tables;
mod tags;
mod tests;
mod traces;

sources! {
    history,
    istanbul,
    changed_functions,
    cpu,
    tests,
    traces,
    events,
    gates,
    frames,
    activity(history_mode: HistoryMode),
    pairs(max_commit_files: pairs::MaxCommitFiles),
    tables(tables: Vec<tables::DataTable>),
    coverage(llvm_cov: CoverageInput; jest: CoverageInput; python_coverage: CoverageInput),
    python_profile(python_profile: CoverageInput),
    build_files(builds: build_files::Builds),
    discovery,
    tags(tag_dimensions: tags::TagDimensions),
}

// The engine keeps the first entity for each id. Reject collisions before a
// second measurement can disappear and make a partial answer look complete.
impl Source {
    fn validate(
        &self,
        output: &ProviderOutput,
        capture: &Capture<'_>,
        code: &HashMap<&str, &EngineLocation>,
        seen: &mut HashSet<String>,
    ) -> Result<(), String> {
        let provider = self.families[0].provider;
        let family = |kind: &str| self.families.iter().find(|f| f.kind == kind);
        if output.provider != provider
            || output.collected.iter().any(|kind| family(kind).is_none())
            || (output.collected.is_empty() && output.limits.is_empty())
        {
            return Err(format!("{provider}: invalid provider or collection scope"));
        }
        let mut files = None;
        for row in &output.entities {
            let id = &row.id;
            if code.contains_key(id.as_str()) || !seen.insert(id.clone()) {
                return Err(format!("{provider}: duplicate row id {id}"));
            }
            let Some(family) = row.subkind.as_deref().and_then(family) else {
                return Err(format!("{provider}: unknown family on row {id}"));
            };
            if row.kind != "extension"
                || row.provider != provider
                || !output.collected.contains(family.kind)
            {
                return Err(format!("{provider}: invalid extension row {id}"));
            }
            if let Some(value) = row.attrs.as_ref().and_then(|a| a.get("joinKey")) {
                let valid = match (value.as_str(), family.key) {
                    (None, _) => false,
                    (Some(key), JoinKey::EntityId) => {
                        code.contains_key(key) || capture.has_commit(key)?
                    }
                    (Some(key), JoinKey::File) => files
                        .get_or_insert_with(|| {
                            listed_files(capture.head)
                                .into_iter()
                                .collect::<HashSet<_>>()
                        })
                        .contains(key),
                };
                if !valid {
                    return Err(format!("{provider}: invalid joinKey on row {id}"));
                }
            }
        }
        Ok(())
    }
}

/// Every collector sees the same code, independent of the order of sources.
fn collect_sources<'a>(
    capture: Capture<'a>,
    sources: impl Iterator<Item = &'static (Source, Needs)> + 'a,
) -> impl Iterator<Item = (&'static str, Result<ProviderOutput, String>)> + 'a {
    let mut seen = HashSet::new();
    let mut code_entities = None;
    sources.filter_map(move |(source, _)| {
        let result = (source.collect)(&capture)
            .transpose()?
            .and_then(|mut output| {
                let code = code_entities.get_or_insert_with(|| {
                    capture
                        .code
                        .iter()
                        .flat_map(|p| &p.entities)
                        .map(|e| (e.id.as_str(), &e.location))
                        .collect()
                });
                source.validate(&output, &capture, code, &mut seen)?;
                locate(&mut output, code);
                Ok(output)
            });
        Some((source.families[0].provider, result))
    })
}

// @topic query-engine-evaluation
pub fn families() -> Vec<Family> {
    SOURCES
        .iter()
        .flat_map(|(s, _)| s.families.iter().copied())
        .collect()
}

// @topic query-engine-evaluation
pub fn engine(head: &EngineSnapshot, outputs: Vec<ProviderOutput>) -> Engine {
    let facts = snapshot_facts(head, &outputs);
    Engine::new(outputs, facts).with_families(families())
}

// @topic query-engine-evaluation
/// Requested providers for one side. Invalid recipes are diagnosed by the query engine.
#[derive(Default)]
pub struct Demand(Vec<Family>);

impl Demand {
    pub fn for_queries<'a>(queries: impl IntoIterator<Item = &'a Value>) -> Self {
        let known = families();
        Self(
            queries
                .into_iter()
                .flat_map(|q| requested_families(&known, q).unwrap_or_default())
                .collect(),
        )
    }

    fn requests(&self, source: &Source) -> bool {
        source.families.iter().any(|f| self.0.contains(f))
    }

    fn needs(&self, input: impl Fn(Needs) -> bool) -> bool {
        SOURCES
            .iter()
            .any(|(source, needs)| input(*needs) && self.requests(source))
    }

    /// Existing standalone recipes include history whenever a base is supplied.
    /// An endpoint comparison can also span unrelated revisions.
    pub fn history_with_base(&self) -> bool {
        !self.on_request() || self.needs(|n| n.history)
    }

    pub fn changes(&self) -> bool {
        self.needs(|n| n.changes)
    }

    /// Whether a source that answers only when named is named.
    pub fn on_request(&self) -> bool {
        self.needs(|n| n.on_request)
    }

    pub fn measurements(&self) -> bool {
        self.needs(|n| n.measurements)
    }

    pub fn requests_kind(&self, kind: &str) -> bool {
        self.0.iter().any(|f| f.kind == kind)
    }

    pub fn code(&self) -> bool {
        self.needs(|n| n.code) || self.requests_kind("table-by-symbol")
    }

    pub fn collect<'a>(
        &'a self,
        head: &'a EngineSnapshot,
        code: &'a [ProviderOutput],
        inputs: Inputs<'a>,
    ) -> impl Iterator<Item = (&'static str, Result<ProviderOutput, String>)> + 'a {
        let capture = Capture {
            head,
            code,
            inputs,
            demand: Some(self),
        };
        collect_sources(
            capture,
            SOURCES
                .iter()
                .filter(move |(source, needs)| !needs.on_request || self.requests(source)),
        )
    }
}

// @topic query-engine-evaluation
/// History prerequisites are checked before the engine diagnoses invalid recipes.
pub fn query_uses_git_history(query: &Value) -> bool {
    Demand(referenced_families(&families(), query)).needs(|n| n.history)
}

/// A host with the commits and files a test gives it.
#[cfg(test)]
#[derive(Default)]
struct Supplied {
    args: SourceArgs,
    commits: Option<Vec<ActivityCommit>>,
    files: HashMap<String, Result<Rc<Value>, String>>,
    texts: HashMap<String, Result<Rc<str>, String>>,
}

#[cfg(test)]
impl Supplied {
    fn inputs(&self) -> Inputs<'_> {
        Inputs {
            extra: Some(Extra {
                args: &self.args,
                host: self,
            }),
            ..Inputs::default()
        }
    }
}

#[cfg(test)]
impl Host for Supplied {
    fn require_commit(&self, _: &str) -> Result<(), String> {
        Ok(())
    }

    fn commits(&self, _: HistoryMode) -> Result<Option<&[ActivityCommit]>, String> {
        Ok(self.commits.as_deref())
    }

    fn measured_json(&self, path: &str) -> Result<Rc<Value>, String> {
        self.files[path].clone()
    }

    fn measured_text(&self, path: &str) -> Result<Rc<str>, String> {
        self.texts[path].clone()
    }
}
