//! Git's traps for the staged and working states, and that the repository is only read.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::SystemTime;

use arch_engine_types::{Config, Snapshot};
use tempfile::{TempDir, tempdir};

use super::{GitState, StateKind};

fn run(repo: &Path, args: &[&str]) -> std::process::Output {
    Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["-c", "user.name=t", "-c", "user.email=t@t"])
        .args(args)
        .output()
        .unwrap()
}

fn git(repo: &Path, args: &[&str]) -> String {
    let output = run(repo, args);
    assert!(output.status.success(), "{args:?}: {output:?}");
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

fn write(repo: &Path, file: &str, text: &str) {
    fs::create_dir_all(repo.join(file).parent().unwrap()).unwrap();
    fs::write(repo.join(file), text).unwrap();
}

/// Every file of `.git` with its bytes and time.
fn repository(repo: &Path) -> BTreeMap<PathBuf, (Vec<u8>, SystemTime)> {
    let mut found = BTreeMap::new();
    let mut pending = vec![repo.join(".git")];
    while let Some(folder) = pending.pop() {
        for entry in fs::read_dir(folder).unwrap() {
            let entry = entry.unwrap();
            if entry.file_type().unwrap().is_dir() {
                pending.push(entry.path());
                continue;
            }
            let modified = entry.metadata().unwrap().modified().unwrap();
            found.insert(entry.path(), (fs::read(entry.path()).unwrap(), modified));
        }
    }
    found
}

fn fixture() -> TempDir {
    let tmp = tempdir().unwrap();
    let d = tmp.path();
    git(d, &["init", "-q", "-b", "main"]);
    git(d, &["config", "core.autocrlf", "true"]);
    write(d, ".gitignore", "ignored.ts\n");
    write(d, ".gitattributes", "*.md filter=x=y\n");
    write(d, "a.ts", "export const a = 1;\n");
    write(d, "gone.ts", "export const gone = 1;\n");
    write(d, "old.ts", "export const moved = 'same content';\n");
    write(d, "doc.md", "base\n");
    git(d, &["add", "-A"]);
    git(d, &["commit", "-qm", "one"]);
    // Configured only now, so that the setup itself runs nothing.
    let clean = format!("touch '{}'; cat", d.join(".git/ran").display());
    git(d, &["config", "filter.x=y.clean", &clean]);
    git(d, &["config", "filter.x=y.required", "true"]);
    tmp
}

fn read(repo: &Path, head: &str) -> (GitState, Snapshot) {
    let state = GitState::open(repo, head).unwrap();
    let snapshot = state.read(&Config::default()).unwrap();
    (state, snapshot)
}

fn files(snapshot: &Snapshot) -> Vec<&str> {
    snapshot.files.keys().map(String::as_str).collect()
}

fn availability<'a>(snapshot: &'a Snapshot, path: &str) -> Option<(&'a str, Option<u64>)> {
    let entry = snapshot.entries.iter().find(|entry| entry.path == path)?;
    Some((entry.availability.as_str(), entry.size))
}

#[test]
fn staged_and_working_states_are_read_without_writing_to_the_repository() {
    let tmp = fixture();
    let d = tmp.path();
    write(d, "a.ts", "export const a = 2;\n");
    git(d, &["add", "a.ts"]);
    write(d, "a.ts", "export const a = 3;\r\n");
    fs::remove_file(d.join("gone.ts")).unwrap();
    fs::rename(d.join("old.ts"), d.join("new.ts")).unwrap();
    write(d, "doc.md", "edited\n");
    write(d, "ignored.ts", "export const no = 1;\n");
    write(d, ".env", "TOKEN=secret\n");
    write(d, "logo.png", "p");
    write(d, "intended.ts", "export const i = 1;\n");
    git(d, &["add", "-N", "intended.ts"]);
    std::os::unix::fs::symlink("a.ts", d.join("link.ts")).unwrap();
    write(d, "nested/inner.ts", "export const n = 1;\n");
    git(&d.join("nested"), &["init", "-q"]);
    // The setup's own `git add` may have run the filter.
    let _ = fs::remove_file(d.join(".git/ran"));
    let before = repository(d);

    let (staged, snapshot) = read(d, ":staged");
    assert_eq!(staged.kind(), StateKind::Staged);
    assert_eq!(snapshot.files["a.ts"], "export const a = 2;\n");
    assert_eq!(
        files(&snapshot),
        [
            ".gitattributes",
            ".gitignore",
            "a.ts",
            "doc.md",
            "gone.ts",
            "old.ts"
        ]
    );
    assert_eq!(staged.commit(), None);
    assert_eq!(staged.head_commit(), Some(&*git(d, &["rev-parse", "HEAD"])));
    assert_eq!(snapshot.revision.as_deref(), Some(staged.revision()));

    let (working, snapshot) = read(d, ":working");
    assert_eq!(
        files(&snapshot),
        [
            ".gitattributes",
            ".gitignore",
            "a.ts",
            "intended.ts",
            "new.ts"
        ]
    );
    assert_eq!(snapshot.files["a.ts"], "export const a = 3;\n");
    assert_eq!(
        availability(&snapshot, "doc.md").unwrap().0,
        "filter-not-run"
    );
    assert_eq!(availability(&snapshot, ".env"), Some(("excluded", None)));
    assert_eq!(availability(&snapshot, "logo.png"), Some(("binary", None)));
    assert_eq!(availability(&snapshot, "link.ts").unwrap().0, "symlink");
    assert_eq!(availability(&snapshot, "nested/inner.ts"), None);
    let renames = working.renames_from("HEAD").unwrap();
    assert_eq!(renames.get("new.ts").map(String::as_str), Some("old.ts"));

    assert!(!d.join(".git/ran").exists(), "a repository filter ran");
    assert!(repository(d) == before, "the repository changed");
}

#[test]
fn a_conflict_stops_the_staged_state_and_is_read_as_it_is_from_the_working_files() {
    let tmp = fixture();
    let d = tmp.path();
    git(d, &["switch", "-qc", "side"]);
    write(d, "a.ts", "export const side = 1;\n");
    git(d, &["commit", "-qm", "side", "--", "a.ts"]);
    git(d, &["switch", "-q", "main"]);
    write(d, "a.ts", "export const main = 1;\n");
    git(d, &["commit", "-qm", "main", "--", "a.ts"]);
    assert!(!run(d, &["merge", "-q", "side"]).status.success());

    let error = GitState::open(d, ":staged").unwrap_err().to_string();
    assert_eq!(
        error,
        "The staged state has 1 unmerged path(s), first: a.ts. Resolve and stage them, or use :working."
    );
    let (_, snapshot) = read(d, ":working");
    assert!(snapshot.files["a.ts"].contains("<<<<<<<"));
}

#[test]
fn working_files_are_read_at_one_moment_or_not_at_all() {
    let tmp = tempdir().unwrap();
    let d = tmp.path();
    git(d, &["init", "-q"]);
    write(d, "a.ts", "first\n");
    let mut passes = 0;
    let state = GitState::open_observed(d, ":working", &mut || {
        if passes == 0 {
            write(d, "a.ts", "second, longer\n");
        }
        passes += 1;
    })
    .unwrap();
    let snapshot = state.read(&Config::default()).unwrap();
    assert_eq!(snapshot.files["a.ts"], "second, longer\n");
    assert_eq!((passes, state.head_commit()), (2, None));

    let mut text = String::from("x");
    let error = GitState::open_observed(d, ":working", &mut || {
        text.push('x');
        write(d, "a.ts", &text);
    })
    .unwrap_err()
    .to_string();
    assert_eq!(
        error,
        "The working files changed while they were being read, last: a.ts. Run the check again."
    );
}
