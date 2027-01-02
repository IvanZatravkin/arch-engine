//! The state a head names: a commit, the staged content, or the working files. The last two are
//! written as a Git tree into a private temporary folder, so that everything reads one state and
//! the repository and its index are only ever read.

use std::collections::{BTreeMap, BTreeSet};
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

use arch_engine_types::snapshot::{Config, Snapshot};

use super::GitCaptureError;
use super::entries::GIT_TIMEOUT;
use super::filters::disable_filters;
use super::interrupt::private_folder;
use super::process::{GitEnv, run_git_in, spawn_git_in};
use super::revisions::{git_prefix, git_top_level, renamed_between, resolve_revision};
use super::scratch::{Scratch, run_state};
use super::snapshots::{read_review_git, read_review_tree};
use super::working::add_working_files;

const STAGED: &str = ":staged";
const WORKING: &str = ":working";

// @topic git-revision-capture
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StateKind {
    Commit,
    Staged,
    Working,
}

impl StateKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Commit => "commit",
            Self::Staged => "staged",
            Self::Working => "working",
        }
    }
}

// @topic git-revision-capture
#[derive(Debug)]
pub struct GitState {
    repo: PathBuf,
    head: String,
    kind: StateKind,
    revision: String,
    head_commit: Option<String>,
    scratch: Scratch,
}

impl GitState {
    /// `head` is a revision, `:staged` or `:working`.
    pub fn open(repo: &Path, head: &str) -> Result<Self, GitCaptureError> {
        Self::open_observed(repo, head, &mut || {})
    }

    /// [`Self::open`], calling `after_pass` after each pass over the working files.
    pub(super) fn open_observed(
        repo: &Path,
        head: &str,
        after_pass: &mut dyn FnMut(),
    ) -> Result<Self, GitCaptureError> {
        let kind = match head {
            STAGED => StateKind::Staged,
            WORKING => StateKind::Working,
            _ => StateKind::Commit,
        };
        if kind == StateKind::Commit {
            let revision = resolve_revision(repo, head)?;
            return Ok(Self {
                repo: repo.to_path_buf(),
                head: head.to_string(),
                kind,
                head_commit: Some(revision.clone()),
                revision,
                scratch: Scratch::default(),
            });
        }
        let root = git_top_level(repo).ok_or_else(|| {
            GitCaptureError::Invalid(format!("{head} needs a Git checkout: {}", repo.display()))
        })?;
        let (revision, scratch) = write_state(&root, kind, after_pass)?;
        Ok(Self {
            repo: repo.to_path_buf(),
            head: head.to_string(),
            kind,
            revision,
            head_commit: current_commit(&root)?,
            scratch,
        })
    }

    /// The tracked inventory and text of this state; `revision` is the commit or tree id.
    pub fn read(&self, config: &Config) -> Result<Snapshot, GitCaptureError> {
        if self.kind == StateKind::Commit {
            let mut snapshot = read_review_git(&self.repo, &self.revision, config)?;
            snapshot.label = self.head.clone();
            return Ok(snapshot);
        }
        let mut snapshot = read_review_tree(
            &self.repo,
            &self.scratch.env,
            &self.head,
            self.revision.clone(),
            config,
            self.scratch.notes.clone(),
        )?;
        if !self.scratch.filtered.is_empty() {
            let prefix = git_prefix(&self.repo)?;
            for entry in &mut snapshot.entries {
                if self
                    .scratch
                    .filtered
                    .contains(&format!("{prefix}{}", entry.path))
                {
                    entry.availability = "filter-not-run".to_string();
                    snapshot.files.remove(&entry.path);
                }
            }
        }
        Ok(snapshot)
    }

    /// New path to old path since the commit `base`, both relative to the checkout.
    pub fn renames_from(&self, base: &str) -> Result<BTreeMap<String, String>, GitCaptureError> {
        let base = resolve_revision(&self.repo, base)?;
        let root = git_top_level(&self.repo).ok_or_else(|| {
            GitCaptureError::Invalid("Cannot locate the Git checkout for renames".into())
        })?;
        // Rename detection would fail on content that was never stored.
        let excluded: Vec<String> = self
            .scratch
            .not_stored
            .iter()
            .map(|path| format!(":(exclude,literal){path}"))
            .collect();
        renamed_between(&root, &self.scratch.env, &base, &self.revision, &excluded)
    }

    /// The commit named by `head`; `None` for a staged or working state, which has no history.
    pub fn commit(&self) -> Option<&str> {
        (self.kind == StateKind::Commit).then_some(&self.revision)
    }

    pub fn kind(&self) -> StateKind {
        self.kind
    }

    /// The commit this state is or sits on; `None` before the first commit.
    pub fn head_commit(&self) -> Option<&str> {
        self.head_commit.as_deref()
    }

    /// The commit or tree id that names what is read.
    pub fn revision(&self) -> &str {
        &self.revision
    }
}

fn current_commit(root: &Path) -> Result<Option<String>, GitCaptureError> {
    let args = ["rev-parse", "--verify", "-q", "HEAD^{commit}"];
    let output = spawn_git_in(root, &[], &args, None, GIT_TIMEOUT)?;
    // 1 means that there is no commit yet.
    match output.code() {
        Some(0) => Ok(Some(
            String::from_utf8_lossy(output.stdout()).trim().to_string(),
        )),
        Some(1) => Ok(None),
        _ => Err(output.failure()),
    }
}

fn git_path(root: &Path, name: &str) -> Result<PathBuf, GitCaptureError> {
    let args = ["rev-parse", "--path-format=absolute", "--git-path", name];
    let out = run_git_in(root, &[], &args, None)?;
    let text = String::from_utf8_lossy(&out);
    Ok(PathBuf::from(text.trim_end_matches('\n')))
}

/// A copy of the index that keeps its time, which Git compares with file times to decide whether
/// an entry must be read again.
fn copy_index(from: &Path, to: &Path) -> Result<(), GitCaptureError> {
    let modified = match fs::metadata(from) {
        Ok(meta) => meta.modified()?,
        // Nothing has been added yet.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    fs::copy(from, to)?;
    fs::File::options()
        .write(true)
        .open(to)?
        .set_modified(modified)?;
    Ok(())
}

/// Writes the staged or working state of the checkout at `root` as a tree and returns its id.
fn write_state(
    root: &Path,
    kind: StateKind,
    after_pass: &mut dyn FnMut(),
) -> Result<(String, Scratch), GitCaptureError> {
    let folder = private_folder()?;
    if folder
        .path()
        .canonicalize()?
        .starts_with(root.canonicalize()?)
    {
        return Err(GitCaptureError::Invalid(
            "The temporary folder is inside the repository; set TMPDIR outside it.".into(),
        ));
    }
    let index = folder.path().join("index");
    let objects = folder.path().join("objects");
    fs::create_dir(&objects)?;
    copy_index(&git_path(root, "index")?, &index)?;
    let repository_objects = git_path(root, "objects")?;
    let mut env: GitEnv = vec![
        ("GIT_INDEX_FILE".into(), Some(index.into_os_string())),
        (
            "GIT_OBJECT_DIRECTORY".into(),
            Some(objects.into_os_string()),
        ),
    ];
    let converting = disable_filters(root, &mut env)?;
    let mut scratch = Scratch {
        env,
        ..Scratch::default()
    };
    // For commands that only read. Writing with the repository's objects known would refresh
    // their file times.
    let alternates = (
        "GIT_ALTERNATE_OBJECT_DIRECTORIES".into(),
        Some(quoted(repository_objects)),
    );
    let mut reading = scratch.env.clone();
    reading.push(alternates.clone());
    match kind {
        StateKind::Staged => reject_conflicts(root, &mut scratch)?,
        _ => add_working_files(root, &mut scratch, &reading, &converting, after_pass)?,
    }
    let args = ["write-tree", "--missing-ok"];
    let tree = run_state(root, &scratch.env, &args, None, &mut scratch.notes)?;
    let tree = String::from_utf8_lossy(&tree).trim().to_string();
    scratch.env.push(alternates);
    scratch._folder = Some(folder);
    Ok((tree, scratch))
}

/// One entry of Git's object directory list, quoted so that a `:` in it does not split it.
fn quoted(path: PathBuf) -> OsString {
    let text = path.to_string_lossy();
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\"")).into()
}

fn reject_conflicts(root: &Path, scratch: &mut Scratch) -> Result<(), GitCaptureError> {
    let args = ["ls-files", "-u", "-z"];
    let out = run_state(root, &scratch.env, &args, None, &mut scratch.notes)?;
    let paths: BTreeSet<&[u8]> = out
        .split(|&b| b == 0)
        .filter_map(|record| record.splitn(2, |&b| b == b'\t').nth(1))
        .collect();
    match paths.first() {
        None => Ok(()),
        Some(first) => Err(GitCaptureError::Invalid(format!(
            "The staged state has {} unmerged path(s), first: {}. Resolve and stage them, or use :working.",
            paths.len(),
            String::from_utf8_lossy(first)
        ))),
    }
}
