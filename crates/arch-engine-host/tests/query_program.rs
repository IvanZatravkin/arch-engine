use std::fs;
use std::path::Path;
use std::process::{Command, Output};

use serde_json::Value;

fn git(repo: &Path, args: &[&str]) {
    let done = Command::new("git")
        .current_dir(repo)
        .args(["-c", "user.name=test"])
        .args(["-c", "user.email=test@example.invalid"])
        .args(args)
        .status()
        .unwrap();
    assert!(done.success(), "git {args:?}");
}

fn program(repo: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_arch-engine"))
        .env("ARCH_ENGINE_CACHE_MB", "0")
        .current_dir(repo)
        .args(args)
        .output()
        .unwrap()
}

#[test]
fn the_engine_program_answers_a_query_and_names_itself() {
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path();
    git(repo, &["init", "-q"]);
    fs::write(repo.join("tsconfig.json"), "{}\n").unwrap();
    fs::write(repo.join("seed.ts"), "export const seed = 1;\n").unwrap();
    fs::write(
        repo.join("plant.ts"),
        "import { seed } from './seed';\nexport const plant = seed;\n",
    )
    .unwrap();
    git(repo, &["add", "."]);
    git(repo, &["commit", "-qm", "fixture"]);

    let query = r#"[["files", "plant.ts"], ["links"]]"#;
    let asked = ["query", "--repo", ".", "--head", "HEAD", "--query", query];
    let output = program(repo, &asked);
    assert!(output.status.success(), "{output:?}");
    let answer: Value = serde_json::from_slice(&output.stdout).unwrap();
    let items = answer["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "{answer}");
    assert_eq!(items[0]["attrs"]["target"], "seed.ts", "{answer}");

    let help = program(repo, &["query", "--help"]);
    let help = String::from_utf8(help.stdout).unwrap();
    assert!(help.starts_with("arch-engine query — "), "{help}");
    assert!(!help.contains("archlens") && !help.contains('{'), "{help}");
    assert!(help.contains(env!("ARCH_ENGINE_SOURCE_SHA256")), "{help}");

    let other = program(repo, &["report"]);
    assert_eq!(other.status.code(), Some(1));
    assert_eq!(
        String::from_utf8(other.stderr).unwrap(),
        "Usage: arch-engine query [options]\n"
    );
}
