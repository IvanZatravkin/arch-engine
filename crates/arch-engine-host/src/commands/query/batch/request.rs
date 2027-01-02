//! The batch-1 request as it arrives on the command line.

use arch_engine_evidence::SourceArgs;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Question {
    pub(super) id: String,
    pub(super) query: Value,
    #[serde(rename = "use", default)]
    pub(super) usage: Usage,
}

#[derive(Deserialize, Default)]
pub(super) enum Usage {
    #[default]
    #[serde(rename = "search")]
    Search,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Capture {
    pub(super) repo: String,
    /// A revision, `:staged` or `:working`.
    pub(super) head: String,
    pub(super) base: Option<String>,
    /// A commit; the reply then names the files renamed since it. Unlike `base`, it asks for no history.
    pub(super) renames_from: Option<String>,
    pub(super) inputs: Option<String>,
    pub(super) project: Option<String>,
    pub(super) history_limit: Option<u32>,
    #[serde(flatten)]
    pub(super) sources: SourceArgs,
    /// Globs relative to `repo`, matched against the listed files of the head.
    pub(super) texts: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    pub(super) version: String,
    pub(super) build: String,
    pub(super) capture: Capture,
    pub(super) questions: Vec<Question>,
}
