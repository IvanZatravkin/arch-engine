use super::*;
use arch_engine_types::{CapturedEntry, Snapshot};
use std::cmp::Ordering;
use std::collections::BTreeMap;

/// Expected answers are those of the TypeScript version.
#[test]
fn a_path_glob_counts_utf16_units_and_stops_at_line_breaks() {
    for (pattern, path, expected) in [
        ("a/?.ts", "a/\u{1f600}.ts", false),
        ("a/??.ts", "a/\u{1f600}.ts", true),
        ("a/\u{1f600}*", "a/\u{1f600}.ts", true),
        ("a/**", "a/x\ry", false),
        ("**/a.ts", "x\u{2028}y/a.ts", false),
        ("a/*", "a/x\ry", true),
    ] {
        assert_eq!(glob_match(pattern, path), expected, "{pattern:?} {path:?}");
    }
}

#[test]
fn js_locale_cmp_uses_multilevel_case_and_punctuation_order() {
    // Primary level separates letters before case breaks ties (CLAUDE.md < sub-map).
    assert_eq!(
        js_locale_cmp(
            "assets/example-pkg/CLAUDE.md",
            "assets/example-pkg/sub-map/art.json"
        ),
        Ordering::Less
    );
    assert_eq!(
        js_locale_cmp(".config/A.md", ".config/commands/item.md"),
        Ordering::Less
    );
    assert_eq!(
        js_locale_cmp("README.md", "registration.json"),
        Ordering::Less
    );

    // Tertiary case order: lowercase precedes uppercase when primary letters match.
    assert_eq!(js_locale_cmp("a", "A"), Ordering::Less);
    assert_eq!(js_locale_cmp("ab", "AB"), Ordering::Less);
    assert_eq!(js_locale_cmp("a", "B"), Ordering::Less);

    // Punctuation follows CLDR non-ignorable order used by Node `localeCompare`.
    let ordered = [" ", "_", "-", ".", "@", "/", "0", "a"];
    for pair in ordered.windows(2) {
        assert_eq!(
            js_locale_cmp(pair[0], pair[1]),
            Ordering::Less,
            "expected {:?} < {:?}",
            pair[0],
            pair[1]
        );
    }
    assert_eq!(js_locale_cmp("a_b", "a-b"), Ordering::Less);
    assert_eq!(js_locale_cmp("a-b", "a.b"), Ordering::Less);
    assert_eq!(js_locale_cmp("a.b", "a@b"), Ordering::Less);
    assert_eq!(js_locale_cmp("a@b", "a/b"), Ordering::Less);
}

#[test]
fn fingerprint_matches_arch_engine_locale_compare_digest() {
    let files = BTreeMap::from([
        (
            "assets/example-pkg/sub-map/art.json".to_string(),
            "{}".to_string(),
        ),
        (
            "assets/example-pkg/CLAUDE.md".to_string(),
            "# doc\n".to_string(),
        ),
        ("a-b.ts".to_string(), "1".to_string()),
        ("a_b.ts".to_string(), "2".to_string()),
        ("a.b.ts".to_string(), "3".to_string()),
        ("@scope/x.ts".to_string(), "4".to_string()),
    ]);
    let links = BTreeMap::from([
        ("z-link".to_string(), "target-z".to_string()),
        ("A-link".to_string(), "target-a".to_string()),
    ]);
    let entries = vec![
        CapturedEntry {
            path: "vendor/b.js".to_string(),
            availability: "excluded".to_string(),
            ..Default::default()
        },
        CapturedEntry {
            path: "vendor/A.js".to_string(),
            availability: "excluded".to_string(),
            ..Default::default()
        },
    ];
    let snap = Snapshot {
        files,
        links,
        entries,
        ..Default::default()
    };
    let eng = to_engine_snapshot(&snap, &Config::default());
    assert_eq!(
        eng.fingerprint,
        "39867d41a7ebe4a14440a6dae40d15b7821c6c85a67b50641a215be9f74624c0"
    );
}

#[test]
fn path_excluded_keeps_generated_folders_below_src() {
    let defaults = Config::default();
    let project_exclude = Config {
        exclude: Some(vec!["src/coverage/**".to_string()]),
        ..Config::default()
    };
    for (path, config, excluded) in [
        ("src/coverage/mod.rs", &defaults, false),
        ("crates/a/src/build/x.rs", &defaults, false),
        ("src/dist/a.js", &defaults, false),
        ("dist/cjs/a.js", &defaults, true),
        ("coverage/src/a.ts", &defaults, true),
        ("node_modules/p/src/dist/a.js", &defaults, true),
        (".git/config", &defaults, true),
        ("src/coverage/private.ts", &project_exclude, true),
    ] {
        assert_eq!(path_excluded(path, config), excluded, "{path}");
    }
}
