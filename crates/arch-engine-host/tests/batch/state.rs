use std::fs;
use std::process::Output;

use serde_json::{Value, json};

use super::{BUILD, call, fixture, git};

const KNOWN_COMMITTED: &str = "export function known(): number { return 42; }\n";
const KNOWN_WORKING: &str = "export function known(): number { return 7; }\n";
const FRESH: &str = "export const fresh = 1;\n";

fn run(repo: &std::path::Path, capture: Value, questions: Value) -> Output {
    let payload =
        json!({"version":"batch-1","build":BUILD,"capture":capture,"questions":questions});
    call(repo, &["query", "--batch", "-"], Some(&payload.to_string()))
}

fn reply(output: &Output) -> Value {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn working_head_reads_uncommitted_files_and_leaves_the_repository_alone() {
    let (dir, committed) = fixture();
    let repo = dir.path();
    fs::write(repo.join("known.ts"), KNOWN_WORKING).unwrap();
    fs::write(repo.join("fresh.ts"), FRESH).unwrap();
    let status_before = git(repo, &["status", "--porcelain"]);
    let index_before = git(repo, &["ls-files", "--stage"]);
    let questions = json!([{"id":"files","query":{"v":1,"steps":[["repositoryFiles"]]}}]);

    let working = reply(&run(
        repo,
        json!({"repo":".","head":":working","texts":["known.ts","fresh.ts","missing.ts"]}),
        questions.clone(),
    ));
    assert_eq!(working["state"], json!({"kind":"working","head":committed}));
    assert_ne!(
        working["snapshot"],
        json!(committed),
        "a state names a tree, not a commit"
    );
    assert_eq!(
        working["texts"],
        json!({"known.ts": KNOWN_WORKING, "fresh.ts": FRESH}),
        "a listed file that is absent from the state is not an entry"
    );
    assert_eq!(git(repo, &["status", "--porcelain"]), status_before);
    assert_eq!(git(repo, &["ls-files", "--stage"]), index_before);

    let commit = reply(&run(
        repo,
        json!({"repo":".","head":committed,"texts":["known.ts"]}),
        questions,
    ));
    assert_eq!(commit["state"], json!({"kind":"commit","head":committed}));
    assert_eq!(commit["snapshot"], json!(committed));
    assert_eq!(commit["texts"], json!({"known.ts": KNOWN_COMMITTED}));
}

#[test]
fn staged_head_reads_the_index_not_the_working_files() {
    let (dir, committed) = fixture();
    let repo = dir.path();
    fs::write(repo.join("known.ts"), KNOWN_WORKING).unwrap();
    fs::write(repo.join("fresh.ts"), FRESH).unwrap();
    git(repo, &["add", "fresh.ts"]);
    let staged = reply(&run(
        repo,
        json!({"repo":".","head":":staged","texts":["known.ts","fresh.ts"]}),
        json!([{"id":"files","query":{"v":1,"steps":[["repositoryFiles"]]}}]),
    ));
    assert_eq!(staged["state"], json!({"kind":"staged","head":committed}));
    assert_eq!(
        staged["texts"],
        json!({"known.ts": KNOWN_COMMITTED, "fresh.ts": FRESH})
    );
}

#[test]
fn uncommitted_heads_refuse_history_and_states_as_base() {
    let (dir, base) = fixture();
    let repo = dir.path();
    fs::write(repo.join("known.ts"), KNOWN_WORKING).unwrap();
    let history = json!([["extensions",{"kind":"git-history-by-file"}],["join","head-file"]]);
    let refused = run(
        repo,
        json!({"repo":".","base":base,"head":":staged","historyLimit":1}),
        json!([{"id":"history","query":history}]),
    );
    assert_eq!(refused.status.code(), Some(1));
    assert!(
        String::from_utf8_lossy(&refused.stderr)
            .contains("history needs a commit; head is :staged."),
        "{}",
        String::from_utf8_lossy(&refused.stderr)
    );

    let state_base = run(
        repo,
        json!({"repo":".","base":":working","head":"HEAD"}),
        json!([{"id":"files","query":{"v":1,"steps":[["repositoryFiles"]]}}]),
    );
    assert_eq!(state_base.status.code(), Some(1));
    assert!(
        String::from_utf8_lossy(&state_base.stderr)
            .contains("base must be a commit; :staged and :working are only valid as head."),
        "{}",
        String::from_utf8_lossy(&state_base.stderr)
    );
}
