use std::{fs, sync::Barrier, thread, time::SystemTime};

use arch_engine_engine::to_engine_snapshot;
use arch_engine_types::graph::{LimitScope, ValueFacts, ValueQuery, ValueRequest};
use arch_engine_types::ts_types::{ImportGap, UncertainImportSite};
use arch_engine_types::{Config, EngineEntity, EngineLimit, EngineRelation, Snapshot};
use serde_json::json;

use super::*;

fn sample(name: &str) -> Vec<ProviderOutput> {
    vec![ProviderOutput {
        provider: name.into(),
        ..Default::default()
    }]
}

#[test]
fn stored_rows_preserve_number_kinds_order_gaps_comments_and_values() {
    let attrs = json!({"z": [null, true, false, i64::MIN, u64::MAX, 0, 1.0, -0.0, "ink"], "a": {}});
    let entity: EngineEntity = serde_json::from_value(json!({
        "id":"m", "kind":"module", "provider":"paint", "certainty":"syntax",
        "location":{"file":"paint.ts"}, "attrs":attrs
    }))
    .unwrap();
    let relation: EngineRelation = serde_json::from_value(json!({
        "kind":"imports", "provider":"paint", "certainty":"syntax", "resolved":false,
        "location":{"file":"paint.ts", "line":1}, "from":"m", "attrs":attrs
    }))
    .unwrap();
    let gap = ImportGap {
        specifier: "pigment".into(),
        reason: "absent".into(),
        runtime: true,
        location: entity.location.clone(),
    };
    let limit = EngineLimit {
        import_gap: Some(gap.clone()),
        ..Default::default()
    };
    let request = ValueQuery::Exports {
        file: "paint.ts".into(),
        name: "ink".into(),
    };
    let facts = ValueFacts {
        source: Some(Box::new(entity.clone())),
        items: vec![entity.clone()],
        limits: vec![limit.clone()],
    };
    let expected = ProviderOutput {
        provider: "paint".into(),
        entities: vec![entity],
        relations: vec![relation].into(),
        comments: [("paint.ts".into(), vec![(3, 9)])].into(),
        limits: vec![limit],
        limit_families: [(0, vec!["imports".into()])].into(),
        limit_scopes: [(
            0,
            LimitScope {
                families: vec!["imports".into()],
                subjects: None,
                paths: Some(vec![]),
            },
        )]
        .into(),
        uncertain_import_sites: [(
            "m".into(),
            UncertainImportSite {
                gap,
                detailed_only: true,
            },
        )]
        .into(),
        values: [(request.clone(), [("paint.ts".into(), facts)].into())].into(),
        collected: ["modules".into()].into(),
        source_globs: vec!["*.ts".into()],
        excluded_directories: vec!["dist".into()],
        universe: vec!["paint.ts".into()],
        ..Default::default()
    };
    let key = Key("paint".into());
    let bytes = blocks::encode(&key, std::slice::from_ref(&expected)).unwrap();
    let mut rows = blocks::decode(&key, &bytes).unwrap();
    drop(bytes);
    let got = rows.pop().unwrap();
    assert_eq!(got.entities, expected.entities);
    assert_eq!(*got.relations, *expected.relations);
    assert_eq!(
        got.entities[0].attrs.as_ref().unwrap().to_string(),
        attrs.to_string()
    );
    assert_eq!(got.limits, expected.limits);
    assert_eq!(got.comments, expected.comments);
    assert_eq!(got.limit_families, expected.limit_families);
    assert_eq!(got.limit_scopes, expected.limit_scopes);
    assert_eq!(got.uncertain_import_sites, expected.uncertain_import_sites);
    let actual = &got.values[&request]["paint.ts"];
    let wanted = &expected.values[&request]["paint.ts"];
    assert_eq!(actual.source, wanted.source);
    assert_eq!(actual.items, wanted.items);
    assert_eq!(actual.limits, wanted.limits);
    assert_eq!(got.collected, expected.collected);
    assert_eq!(got.universe, expected.universe);
    assert_eq!(got.source_globs, expected.source_globs);
    assert_eq!(got.excluded_directories, expected.excluded_directories);
}

#[test]
fn embedded_delimiters_do_not_move_text_between_files() {
    let capture = |a: &str, b: &str| {
        let source = Snapshot {
            files: [("a.ts".into(), a.into()), ("b.ts".into(), b.into())].into(),
            ..Default::default()
        };
        to_engine_snapshot(&source, &Config::default())
    };
    let left = capture("red\0f\0b.ts\0blue", "green");
    let right = capture("red", "blue\0f\0b.ts\0green");
    assert_eq!(left.fingerprint, right.fingerprint);
    assert_ne!(
        Key::new(&left, None, "full", &[]),
        Key::new(&right, None, "full", &[])
    );
}

#[test]
fn identity_tracks_content_inventory_project_plan_and_sorted_requests() {
    let mut capture = Snapshot {
        label: ":working".into(),
        files: [("ink.ts".into(), "red".into())].into(),
        ..Default::default()
    };
    let snapshot = to_engine_snapshot(&capture, &Config::default());
    let key = Key::new(&snapshot, None, "full", &[]);
    capture.label = ":staged".into();
    capture.revision = Some("next".into());
    let read = |s: &Snapshot| {
        Key::new(
            &to_engine_snapshot(s, &Config::default()),
            None,
            "full",
            &[],
        )
    };
    assert_eq!(key, read(&capture));
    capture.files.insert("ink.ts".into(), "tan".into());
    assert_ne!(key, read(&capture));
    let mut changed = snapshot.clone();
    changed.inventory.push("paper".into());
    assert_ne!(key, Key::new(&changed, None, "full", &[]));
    assert_ne!(key, Key::new(&snapshot, Some("colors"), "full", &[]));
    assert_ne!(key, Key::new(&snapshot, None, "imports", &[]));
    let mut requests = [
        ValueRequest {
            query: ValueQuery::ExternalJsx,
            globs: None,
        },
        ValueRequest {
            query: ValueQuery::Entries("colors".into()),
            globs: Some(vec!["*.ts".into()]),
        },
    ];
    let keyed = |v: &[ValueRequest]| Key::new(&snapshot, None, "full", v);
    let values = keyed(&requests);
    assert_ne!(values, key);
    requests.reverse();
    assert_eq!(values, keyed(&requests));
    requests[0].globs = None;
    assert_ne!(values, keyed(&requests));
}

#[test]
fn corrupt_or_misplaced_readings_are_replaced_before_reuse() {
    let dir = tempfile::tempdir().unwrap();
    let folder = Folder::within(dir.path(), "readings", "ink", 1 << 20, 5).unwrap();
    let key = Key("red".into());
    let good = blocks::encode(&key, &sample("old")).unwrap();
    let mut wrong_build = good.clone();
    let build = crate::BUILD_ID.as_bytes();
    let start = good.windows(build.len()).position(|w| w == build).unwrap();
    wrong_build[start] ^= 1;
    let mut damaged = good.clone();
    *damaged.last_mut().unwrap() ^= 1;
    for bytes in [
        good[..good.len() - 1].to_vec(),
        wrong_build,
        damaged,
        blocks::encode(&Key("tan".into()), &sample("old")).unwrap(),
    ] {
        folder.write(&key.0, &bytes).unwrap();
        let (code, state) = within(Some(&folder), &key, None, || sample("fresh"));
        assert_eq!((state, code[0].provider.as_str()), (Reading::New, "fresh"));
        let (code, state) = within(Some(&folder), &key, None, || panic!("collected twice"));
        assert_eq!(
            (state, code[0].provider.as_str()),
            (Reading::Stored, "fresh")
        );
    }
}

#[test]
fn imports_prefer_an_exact_reading_then_use_the_supplied_full_one() {
    let dir = tempfile::tempdir().unwrap();
    let folder = Folder::within(dir.path(), "readings", "ink", 1 << 20, 5);
    let exact = Key("imports".into());
    let full = Key("full".into());
    let get = || {
        within(folder.as_ref(), &exact, Some(&full), || {
            panic!("cache miss")
        })
    };
    within(folder.as_ref(), &full, None, || sample("wide"));
    let (code, state) = get();
    assert_eq!(
        (state, code[0].provider.as_str()),
        (Reading::Stored, "wide")
    );
    within(folder.as_ref(), &exact, None, || sample("narrow"));
    assert_eq!(get().0[0].provider, "narrow");
}

#[test]
fn concurrent_callers_collect_once_and_leave_the_lock_file() {
    let dir = tempfile::tempdir().unwrap();
    let folder = Folder::within(dir.path(), "readings", "ink", 1 << 20, 5).unwrap();
    let start = Barrier::new(2);
    let key = Key("red".into());
    let read = || {
        start.wait();
        within(Some(&folder), &key, None, || sample("ink"))
    };
    let (a, b) = thread::scope(|scope| {
        let other = scope.spawn(read);
        (read(), other.join().unwrap())
    });
    assert_eq!(a.0[0].provider, "ink");
    assert_eq!(b.0[0].provider, "ink");
    assert_ne!(a.1, b.1);
    assert!(dir.path().join("readings/ink/red.lock").is_file());
}

#[test]
fn eviction_counts_all_scopes_removes_leftovers_and_skips_locks_and_active_files() {
    let dir = tempfile::tempdir().unwrap();
    let open = |scope| Folder::within(dir.path(), "readings", scope, 6, 3).unwrap();
    let old = open("ink");
    let new = open("paper");
    let path = dir.path().join("readings/ink");
    fs::write(path.join("pending.tmp"), b"unfinished").unwrap();
    let guard = old.lock("red").unwrap();
    old.write("red", b"1").unwrap();
    old.write("tan", b"2").unwrap();
    old.write("blue", b"3").unwrap();
    for name in ["red", "tan"] {
        fs::File::options()
            .write(true)
            .open(path.join(name))
            .unwrap()
            .set_modified(SystemTime::UNIX_EPOCH)
            .unwrap();
    }
    new.write("pink", b"4").unwrap();
    assert_eq!(old.read("tan"), None);
    assert_eq!(old.read("red").unwrap(), b"1");
    drop(guard);
    new.write("pink", b"44444").unwrap();
    assert_eq!(old.names(), ["blue"]);
    assert!(!path.join("pending.tmp").exists());
    assert!(path.join("red.lock").is_file());
}

#[test]
fn unavailable_storage_keeps_the_fresh_answer() {
    let dir = tempfile::tempdir().unwrap();
    let tiny = Folder::within(dir.path(), "readings", "ink", 1, 1).unwrap();
    let key = Key("red".into());
    for folder in [None, Some(&tiny)] {
        let (code, state) = within(folder, &key, None, || sample("ink"));
        assert_eq!((state, code[0].provider.as_str()), (Reading::New, "ink"));
    }
    assert!(tiny.names().is_empty());
}
