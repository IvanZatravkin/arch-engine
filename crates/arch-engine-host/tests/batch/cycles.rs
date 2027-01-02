use std::process::Output;

use serde_json::{Value, json};

use super::{BUILD, call, git};

mod links;
mod loads;
mod resolution;
mod unresolved;

fn run_batch(repo: &std::path::Path, head: &str, project: &str, questions: Value) -> Output {
    let payload = json!({"version":"batch-1","build":BUILD,
        "capture":{"repo":".","head":head,"project":project},"questions":questions});
    call(repo, &["query", "--batch", "-"], Some(&payload.to_string()))
}
