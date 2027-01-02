use std::collections::BTreeSet;
use std::path::Path;

#[test]
fn every_folder_has_one_source() {
    let (_, list) = include_str!("../src/lib.rs")
        .split_once("sources! {")
        .unwrap();
    let registered: BTreeSet<_> = list
        .split_once('}')
        .unwrap()
        .0
        .split(',')
        .map(str::trim)
        .filter(|row| !row.is_empty())
        .map(|row| row.split('(').next().unwrap().to_owned())
        .collect();
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let mut folders = BTreeSet::new();
    for entry in std::fs::read_dir(root).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name().into_string().unwrap();
        if entry.file_type().unwrap().is_dir() {
            folders.insert(name);
        } else if name.ends_with(".rs") {
            assert_eq!(name, "lib.rs", "each source needs a folder");
        }
    }
    assert_eq!(folders, registered);
}

#[test]
fn the_client_declares_every_request_field() {
    let client = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../clients/query/run.d.mts");
    let client = std::fs::read_to_string(client).unwrap();
    let (_, capture) = client.split_once("export type Capture = {").unwrap();
    let capture = capture.split_once("};").unwrap().0;
    // The refusal of an unknown field lists the fields `sources!` declares.
    let refusal = serde_json::from_str::<arch_engine_evidence::SourceArgs>(r#"{"?":0}"#)
        .err()
        .unwrap()
        .to_string();
    let fields: Vec<_> = refusal.split('`').skip(3).step_by(2).collect();
    assert!(fields.contains(&"llvmCov"), "{refusal}");
    for field in fields {
        assert!(
            capture.contains(&format!(" {field}?: ")),
            "add {field} to Capture in clients/query/run.d.mts"
        );
    }
}
