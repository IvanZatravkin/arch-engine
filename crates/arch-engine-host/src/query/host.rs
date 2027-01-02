//! Reads the files and commits that evidence sources ask for, each at most once per run.

mod git;

use std::cell::{OnceCell, RefCell};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use arch_engine_capture::connectors_host::read_file_capped;
use arch_engine_evidence::{ActivityCommit, Extra, HistoryMode, Host, SourceArgs};
use arch_engine_facts::connectors::checks::DEFAULT_MAX_INPUT_BYTES;
use serde_json::Value;

use super::read_text;

type Measured<T> = Result<Rc<T>, String>;

// @topic external-input-connectors
/// Queries, batches and reports all supply their sources through this host.
pub struct SourceHost {
    args: SourceArgs,
    repo: Option<PathBuf>,
    base: Option<String>,
    /// The commit read as head, or the name of an uncommitted head.
    head: Result<String, &'static str>,
    history_limit: u32,
    commits: OnceCell<Vec<ActivityCommit>>,
    texts: RefCell<HashMap<String, Measured<str>>>,
    files: RefCell<HashMap<String, Measured<Value>>>,
}

impl SourceHost {
    pub fn new(
        args: SourceArgs,
        repo: Option<&Path>,
        base: Option<&str>,
        head: Result<&str, &'static str>,
        history_limit: u32,
    ) -> Self {
        Self {
            args,
            repo: repo.map(Path::to_path_buf),
            base: base.map(str::to_string),
            head: head.map(str::to_string),
            history_limit,
            commits: OnceCell::new(),
            texts: RefCell::default(),
            files: RefCell::default(),
        }
    }

    pub fn extra(&self) -> Extra<'_> {
        Extra {
            args: &self.args,
            host: self,
        }
    }

    /// The commit that `what` reads. An uncommitted head has none.
    pub fn commit(&self, what: &str) -> Result<&str, String> {
        self.head
            .as_deref()
            .map_err(|kind| format!("{what} needs a commit; head is :{kind}."))
    }
}

impl Host for SourceHost {
    fn require_commit(&self, what: &str) -> Result<(), String> {
        self.commit(what).map(|_| ())
    }

    fn commits(&self, mode: HistoryMode) -> Result<Option<&[ActivityCommit]>, String> {
        let repo = self
            .repo
            .as_deref()
            .ok_or("Git activity requires a live --repo capture.")?;
        let Some(base) = self.base.as_deref() else {
            return Ok(None);
        };
        if let Some(commits) = self.commits.get() {
            return Ok(Some(commits));
        }
        let head = self.commit("history")?;
        let commits = git::collect_activity(repo, base, head, self.history_limit, mode)?;
        Ok(Some(self.commits.get_or_init(|| commits)))
    }

    fn measured_text(&self, path: &str) -> Result<Rc<str>, String> {
        self.texts
            .borrow_mut()
            .entry(path.to_string())
            .or_insert_with(|| read_measured(path))
            .clone()
    }

    fn measured_json(&self, path: &str) -> Measured<Value> {
        self.files
            .borrow_mut()
            .entry(path.to_string())
            .or_insert_with(|| {
                serde_json::from_str(self.measured_text(path)?.as_ref())
                    .map(Rc::new)
                    .map_err(|error| format!("Invalid JSON in coverage file {path}: {error}"))
            })
            .clone()
    }
}

fn read_measured(path: &str) -> Measured<str> {
    let meta = std::fs::symlink_metadata(path)
        .map_err(|error| format!("Cannot read measurement file {path}: {error}"))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!("Measurement file {path} is not a regular file."));
    }
    let read =
        read_file_capped(path, DEFAULT_MAX_INPUT_BYTES, None).map_err(|failure| failure.detail)?;
    std::str::from_utf8(&read.buffer)
        .map(Rc::from)
        .map_err(|error| format!("Invalid UTF-8 in measurement file {path}: {error}"))
}

// @topic external-input-connectors
/// The `--sources` option: JSON text or `@file` with the fields a batch takes in `capture`.
pub fn read_source_args(input: Option<&str>) -> Result<SourceArgs, String> {
    let Some(input) = input else {
        return Ok(SourceArgs::default());
    };
    // Read straight into the type: an untyped value would drop a repeated key.
    serde_json::from_str(&read_text(input, "sources")?).map_err(|error| match error.classify() {
        serde_json::error::Category::Data => format!("Invalid --sources: {error}"),
        _ => format!("Invalid sources JSON: {error}"),
    })
}
