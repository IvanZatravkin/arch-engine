use std::rc::Rc;

use arch_engine_engine::to_engine_snapshot;
use arch_engine_types::UncapturedEntry;
use arch_engine_types::graph::ProviderOutput;
use serde_json::json;

use super::super::{Capture, SourceArgs, Supplied};
use super::{BuildInput, Builds, ROWS, SOURCE, lists};

fn build(name: &str, files: &[&str], folder: &str, revision: &str) -> BuildInput {
    BuildInput {
        name: name.into(),
        files: files.iter().map(|file| (*file).into()).collect(),
        root: "/repo".into(),
        folder: folder.into(),
        revision: revision.into(),
    }
}

fn run(
    revision: Option<&str>,
    files: &[&str],
    builds: Vec<BuildInput>,
    lists: &[(&str, Result<&str, &str>)],
) -> ProviderOutput {
    let mut head = to_engine_snapshot(&Default::default(), &Default::default());
    head.revision = revision.map(str::to_owned);
    let (images, code): (Vec<&str>, Vec<&str>) = files.iter().partition(|f| f.ends_with(".png"));
    head.files = (code.into_iter())
        .map(|file| (file.into(), String::new()))
        .collect();
    let unread = |image: &str| UncapturedEntry {
        path: image.into(),
        kind: "file".into(),
        reason: "binary".into(),
    };
    head.uncaptured = images.into_iter().map(unread).collect();
    let given = Supplied {
        args: SourceArgs {
            builds: Some(Builds(builds)),
            ..SourceArgs::default()
        },
        texts: lists
            .iter()
            .map(|(path, text)| {
                let text = match text {
                    Ok(text) => Ok(Rc::<str>::from(*text)),
                    Err(error) => Err((*error).into()),
                };
                ((*path).into(), text)
            })
            .collect(),
        ..Supplied::default()
    };
    (SOURCE.collect)(&Capture::of(&head, &[], given.inputs()))
        .expect("collect builds")
        .expect("builds were supplied")
}

fn row<'a>(output: &'a ProviderOutput, path: &str) -> &'a arch_engine_types::EngineEntity {
    output
        .entities
        .iter()
        .find(|entity| entity.attrs.as_ref().unwrap()["joinKey"] == path)
        .expect("file row")
}

#[test]
fn release_lists_make_rows_for_each_measured_build() {
    let output = run(
        Some("rev"),
        &["src/a.rs", "src/b.rs", "src/shared.rs"],
        vec![
            build("web", &["web.d"], "", "rev"),
            build("sim", &["sim.d"], "", "rev"),
        ],
        &[
            ("web.d", Ok("out: /repo/src/a.rs /repo/src/shared.rs\n")),
            ("sim.d", Ok("out: /repo/src/b.rs /repo/src/shared.rs\n")),
        ],
    );
    let a = row(&output, "src/a.rs");
    let shared = row(&output, "src/shared.rs");
    assert_eq!(output.entities.len(), 3);
    assert!(output.collected.contains(ROWS.kind));
    assert_eq!(
        a.attrs.as_ref().unwrap(),
        &json!({"joinKey": "src/a.rs", "web": true, "sim": false, "buildCount": 1})
    );
    assert_eq!(
        shared.attrs.as_ref().unwrap(),
        &json!({"joinKey": "src/shared.rs", "web": true, "sim": true, "buildCount": 2})
    );
    assert_eq!(a.location.file, "src/a.rs");
    assert_eq!((a.location.line, a.location.column), (1, 1));
}

#[test]
fn debug_lists_resolve_relative_and_escaped_paths_and_limit_bad_paths() {
    let output = run(
        Some("rev"),
        &[
            "crates/demo/src/lib.rs",
            "crates/demo/shared.rs",
            "crates/demo/src/modules/space name.rs",
        ],
        vec![BuildInput {
            name: "debug".into(),
            files: vec!["debug.d".into()],
            root: "/repo".into(),
            folder: "crates/demo/src".into(),
            revision: "rev".into(),
        }],
        &[(
            "debug.d",
            Ok(
                "# compiler comment\npath:\nobj: lib.rs ../shared.rs modules/space\\ name.rs ../../../../outside.rs missing-a.rs missing-b.rs missing-c.rs\n\n",
            ),
        )],
    );
    assert_eq!(output.entities.len(), 3);
    assert!(
        row(&output, "crates/demo/shared.rs")
            .attrs
            .as_ref()
            .unwrap()["debug"]
            .as_bool()
            .unwrap()
    );
    let detail = &output.limits[0].detail;
    assert!(detail.contains("4 paths"));
    assert!(
        detail.contains("outside.rs")
            && detail.contains("missing-a.rs")
            && detail.contains("missing-b.rs")
    );
    assert!(!detail.contains("missing-c.rs"));
}

#[test]
fn invalid_build_requests_are_refused() {
    let mut reserved = build("joinKey", &["list"], "", "rev");
    assert!(Builds::try_from(vec![reserved.clone()]).is_err());
    assert!(Builds::try_from(vec![build("", &["list"], "", "rev")]).is_err());
    reserved.name = "web".into();
    reserved.root = "relative".into();
    assert!(Builds::try_from(vec![reserved]).is_err());
    assert!(Builds::try_from(vec![build("web", &[], "", "rev")]).is_err());
    assert!(
        Builds::try_from(vec![
            build("web", &["one"], "", "rev"),
            build("web", &["two"], "", "rev"),
        ])
        .is_err()
    );
}

#[test]
fn revision_mismatch_has_no_rows_for_that_build() {
    let output = run(
        Some("head"),
        &["src/lib.rs"],
        vec![build("web", &["web.d"], "", "other")],
        &[("web.d", Err("must not be read"))],
    );
    assert!(output.entities.is_empty());
    assert_eq!(output.limits.len(), 1);
    assert!(output.limits[0].detail.contains("does not match"));
    assert!(!output.limits[0].detail.contains("must not be read"));
}

#[test]
fn unreadable_build_does_not_add_false_values_to_good_rows() {
    let output = run(
        Some("rev"),
        &["src/good.rs"],
        vec![
            build("broken", &["broken.d"], "", "rev"),
            build("good", &["good.d"], "", "rev"),
        ],
        &[
            ("broken.d", Err("denied")),
            ("good.d", Ok("out: /repo/src/good.rs\n")),
        ],
    );
    let attrs = row(&output, "src/good.rs").attrs.as_ref().unwrap();
    assert_eq!(attrs["good"], json!(true));
    assert!(attrs.get("broken").is_none());
    assert_eq!(attrs["buildCount"], json!(1));
    assert_eq!(output.limits.len(), 1);
    assert!(output.limits[0].detail.contains("denied"));
}

#[test]
fn dependency_parser_skips_empty_rules_and_keeps_escaped_spaces() {
    let mut paths = Default::default();
    let text = "path:\nrule: one.rs with\\ space.rs\n";
    assert_eq!(lists::parse(text, &mut paths), 0);
    assert_eq!(Vec::from_iter(paths), ["one.rs", "with space.rs"]);
}

#[test]
fn a_build_is_measured_if_its_lists_name_a_file_of_the_repository() {
    let builds = ["empty", "other", "web", "art"].map(|name| build(name, &[name], "", "rev"));
    let lists = [
        ("empty", Ok("")),
        ("other", Ok("{\"files\":[\"src/a.rs\"]}\n")),
        ("web", Ok("out: src/a.rs \\\n  src/b.rs\n")),
        ("art", Ok("out: lamp.png\n")),
    ];
    let files = ["src/a.rs", "src/b.rs", "lamp.png"];
    let output = run(Some("rev"), &files, builds.into(), &lists);
    let rows: Vec<_> = output.entities.iter().map(|row| &row.attrs).collect();
    assert_eq!(
        json!(rows),
        json!([
            {"joinKey": "lamp.png", "web": false, "art": true, "buildCount": 1},
            {"joinKey": "src/a.rs", "web": true, "art": false, "buildCount": 1},
        ])
    );
    let limits: Vec<_> = output.limits.iter().map(|l| l.detail.as_str()).collect();
    assert_eq!(
        limits,
        [
            "Build empty was not measured: its dependency lists name no file of the repository.",
            "Build other: 1 lines of its dependency lists were not understood. Files that they name may be missing from the answer.",
            "Build other was not measured: its dependency lists name no file of the repository.",
            "Build web: 2 lines of its dependency lists were not understood. Files that they name may be missing from the answer.",
        ]
    );
}
