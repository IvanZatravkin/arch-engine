//! Saved readings and the step `near`, each test with a cache folder of its own.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde_json::{Value, json};
use tempfile::{TempDir, tempdir};

use super::{BUILD, fixture, git};

struct Program<'a> {
    repo: &'a Path,
    cache: TempDir,
    megabytes: Option<&'a str>,
    model: Option<&'a Path>,
    cache_home: Option<&'a str>,
}

impl<'a> Program<'a> {
    fn new(repo: &'a Path) -> Self {
        Self {
            repo,
            cache: tempdir().unwrap(),
            megabytes: None,
            model: None,
            cache_home: None,
        }
    }

    fn call(&self, args: &[&str], input: &str) -> Value {
        let mut command = Command::new(env!("CARGO_BIN_EXE_arch-engine"));
        command
            .current_dir(self.repo)
            .env("HOME", self.cache.path())
            .env("XDG_CACHE_HOME", self.cache.path())
            .env("TMPDIR", self.cache.path())
            .env_remove("ARCH_ENGINE_CACHE_MB")
            .env_remove("ARCH_ENGINE_MODEL")
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(megabytes) = self.megabytes {
            command.env("ARCH_ENGINE_CACHE_MB", megabytes);
        }
        if let Some(model) = self.model {
            command.env("ARCH_ENGINE_MODEL", model);
        }
        if let Some(cache_home) = self.cache_home {
            command.env("XDG_CACHE_HOME", cache_home);
        }
        let mut child = command.spawn().unwrap();
        let mut stdin = child.stdin.take().unwrap();
        stdin.write_all(input.as_bytes()).unwrap();
        drop(stdin);
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice(&output.stdout).unwrap()
    }

    fn batch(&self, head: &str, query: &Value) -> Value {
        let request = json!({"version": "batch-1", "build": BUILD,
            "capture": {"repo": ".", "head": head}, "questions": [{"id": "q", "query": query}]});
        self.call(&["query", "--batch", "-"], &request.to_string())
    }

    fn single(&self, head: &str, query: &Value) -> Value {
        let query = query.to_string();
        let args = ["query", "--repo", ".", "--head", head, "--query", &query];
        self.call(&args, "")
    }

    /// The saved readings, without the files that lock them.
    fn saved(&self) -> Vec<PathBuf> {
        let readings = self.cache.path().join("arch-engine/readings").join(BUILD);
        let mut files: Vec<_> = fs::read_dir(readings)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.extension().is_none_or(|extension| extension != "lock"))
            .collect();
        files.sort();
        files
    }
}

fn names(answer: &Value) -> Vec<&str> {
    let items = answer["items"].as_array().unwrap();
    items
        .iter()
        .map(|item| item["name"].as_str().unwrap())
        .collect()
}

#[test]
fn uncommitted_content_is_read_once_and_again_after_an_edit() {
    let query = json!([["files", "known.ts"], ["declarations"]]);
    for head in [":working", ":staged"] {
        let (dir, _) = fixture();
        let program = Program::new(dir.path());
        let first = program.batch(head, &query);
        assert_eq!(first["reading"], "new", "{head}");
        let second = program.batch(head, &query);
        assert_eq!(second["reading"], "stored", "{head}");
        assert_eq!(second["results"], first["results"], "{head}");
        assert_eq!(names(&second["results"][0]), ["known"], "{head}");

        fs::write(
            dir.path().join("known.ts"),
            "export function renamed(): number { return 42; }\n",
        )
        .unwrap();
        git(dir.path(), &["add", "known.ts"]);
        let edited = program.batch(head, &query);
        assert_eq!(edited["reading"], "new", "{head}");
        assert_eq!(names(&edited["results"][0]), ["renamed"], "{head}");
        let left = fs::read_dir(program.cache.path()).unwrap().count();
        assert_eq!(left, 1, "only the cache stays, {head}");
    }
}

#[test]
fn a_full_reading_answers_imports_and_single_queries_with_the_same_rows_and_gaps() {
    let (dir, head) = fixture();
    let mut program = Program::new(dir.path());
    let full = program.batch(&head, &json!([["declarations"]]));
    assert_eq!(full["plan"], "full");
    assert_eq!(full["reading"], "new");

    let links = json!([["files", "index.ts"], ["links"]]);
    let batch = program.batch(&head, &links);
    let single = program.single(&head, &links);
    assert_eq!(batch["plan"], "imports");
    assert_eq!(batch["reading"], "stored");
    assert_eq!(single["reading"], "stored");
    assert_eq!(program.saved().len(), 1);

    program.megabytes = Some("0");
    for _ in 0..2 {
        let fresh = program.batch(&head, &links);
        assert_eq!(
            fresh["reading"], "new",
            "nothing is saved with a limit of 0"
        );
        assert_eq!(fresh["results"], batch["results"]);
    }
    let fresh = program.single(&head, &links);
    assert_eq!(fresh["reading"], "new");
    for key in ["items", "limits", "unmeasured"] {
        assert_eq!(single[key], fresh[key], "{key}");
        assert_eq!(single[key], batch["results"][0][key], "{key}");
    }
    let gaps = single["limits"].as_array().unwrap();
    assert!(
        gaps.iter().any(|gap| gap["specifier"] == "./missing"),
        "{single}"
    );
}

#[test]
fn a_saved_reading_that_was_cut_short_is_read_anew() {
    let (dir, head) = fixture();
    let program = Program::new(dir.path());
    let query = json!([["files", "known.ts"], ["declarations"]]);
    let first = program.batch(&head, &query);
    let saved = program.saved();
    let [file] = saved.as_slice() else {
        panic!("one reading: {saved:?}");
    };
    let bytes = fs::read(file).unwrap();
    fs::write(file, &bytes[..bytes.len() / 2]).unwrap();
    for reading in ["new", "stored"] {
        let reply = program.batch(&head, &query);
        assert_eq!(reply["reading"], reading);
        assert_eq!(reply["results"], first["results"]);
    }
}

#[test]
fn a_relative_cache_folder_counts_as_not_set() {
    let (dir, head) = fixture();
    let mut program = Program::new(dir.path());
    program.cache_home = Some("kept");
    program.batch(&head, &json!([["declarations"]]));
    assert!(!dir.path().join("kept").exists());
    let readings = program.cache.path().join(".cache/arch-engine/readings");
    assert!(readings.join(BUILD).is_dir());
}

#[test]
fn an_answer_that_needs_no_code_names_no_reading() {
    let (dir, head) = fixture();
    let program = Program::new(dir.path());
    let query = json!([["repositoryFiles"]]);
    assert_eq!(program.batch(&head, &query).get("reading"), None);
    assert_eq!(program.single(&head, &query).get("reading"), None);
}

#[cfg(feature = "meaning")]
#[test]
fn near_ranks_by_words_without_a_usable_model_and_says_so_only_if_meaning_was_asked() {
    let (dir, head) = fixture();
    let mut program = Program::new(dir.path());
    let near = |by: &str| {
        json!([["files", "*.ts"], ["declarations"],
            ["near", {"text": "returns a number", "by": by}]])
    };
    let damaged = tempdir().unwrap();
    fs::create_dir(damaged.path().join("lib")).unwrap();
    for (name, text) in [
        ("lib/libonnxruntime.so.1.23.2", "not a library"),
        ("lib/libonnxruntime.so.1.23.2.sha256", "0000\n"),
        ("model_quantized.onnx", "not a model"),
        ("tokenizer.json", "{}"),
    ] {
        fs::write(damaged.path().join(name), text).unwrap();
    }
    let absent = damaged.path().join("absent");
    for (model, by, is_damaged) in [
        (damaged.path(), "words", None),
        (damaged.path(), "meaning", Some(true)),
        (absent.as_path(), "meaning", Some(false)),
    ] {
        program.model = Some(model);
        let batch = program.batch(&head, &near(by));
        let answer = &batch["results"][0];
        assert_eq!(names(answer), ["known", "answer"], "{by}");
        assert_eq!(answer["items"][0]["attrs"]["near.by"], "words", "{by}");
        let limits = answer["limits"].as_array().unwrap();
        let about_model: Vec<_> = limits
            .iter()
            .filter_map(|limit| limit["detail"].as_str())
            .filter(|detail| detail.contains("arch-engine model get"))
            .map(|detail| detail.contains("damaged"))
            .collect();
        assert_eq!(about_model, Vec::from_iter(is_damaged), "{answer}");

        let single = program.single(&head, &near(by));
        for key in ["items", "limits", "unmeasured"] {
            assert_eq!(single[key], answer[key], "{by}: {key}");
        }
    }
}

#[cfg(feature = "meaning")]
#[test]
fn near_refuses_a_model_that_is_not_the_pinned_one() {
    let (dir, head) = fixture();
    let mut program = Program::new(dir.path());
    let model = tempdir().unwrap();
    fs::create_dir(model.path().join("lib")).unwrap();
    let checksum = arch_engine_engine::sha256_hex("library");
    for (name, text) in [
        ("lib/libonnxruntime.so.1.23.2", "library"),
        ("lib/libonnxruntime.so.1.23.2.sha256", checksum.as_str()),
        ("model_quantized.onnx", "another model"),
        ("tokenizer.json", "{}"),
    ] {
        fs::write(model.path().join(name), text).unwrap();
    }
    program.model = Some(model.path());
    let query = json!([
        ["files", "*.ts"],
        ["declarations"],
        ["near", "returns a number"]
    ]);
    let answer = &program.batch(&head, &query)["results"][0];
    assert_eq!(answer["items"][0]["attrs"]["near.by"], "words");
    assert_eq!(
        answer["limits"][0]["detail"],
        "Ranked by words: no model could be opened. `arch-engine model get` fetches it (173 MB). \
         The model there is damaged (model_quantized.onnx doesn't match its checksum)."
    );
}

#[cfg(not(feature = "meaning"))]
#[test]
fn built_without_search_by_meaning_near_ranks_by_words_and_names_the_program_that_has_it() {
    let (dir, head) = fixture();
    let mut program = Program::new(dir.path());
    let model = tempdir().unwrap();
    program.model = Some(model.path());
    for (by, expected) in [
        ("words", None),
        (
            "meaning",
            Some(
                "Ranked by words: this program is built without search by meaning. \
                 Use `arch-engine`.",
            ),
        ),
    ] {
        let query = json!([["files", "*.ts"], ["declarations"],
            ["near", {"text": "returns a number", "by": by}]]);
        let answer = &program.batch(&head, &query)["results"][0];
        assert_eq!(names(answer), ["known", "answer"], "{by}");
        assert_eq!(answer["items"][0]["attrs"]["near.by"], "words", "{by}");
        let limits: Vec<_> = answer["limits"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|limit| limit["detail"].as_str())
            .filter(|detail| detail.contains("meaning") || detail.contains("model"))
            .collect();
        assert_eq!(limits, Vec::from_iter(expected), "{by}");
    }
    let help = super::call(dir.path(), &["query", "--help"], None).stdout;
    let help = String::from_utf8(help).unwrap();
    assert!(help.contains("built without search by meaning"), "{help}");
    assert!(!help.contains("model get"), "{help}");
}
