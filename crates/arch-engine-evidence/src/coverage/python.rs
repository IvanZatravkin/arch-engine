//! Line coverage of Python functions, and the tests that ran them, from a coverage.py JSON export
//! in format 3.

use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;

use arch_engine_facts::connectors::exports::{Functions, last_line};

use super::*;

type Lines = (BTreeSet<u32>, BTreeSet<u32>);

pub(super) fn collect(capture: &Capture<'_>, input: &CoverageInput, output: &mut ProviderOutput) {
    let asked: Vec<Family> = [PYTHON, PYTHON_TESTS]
        .into_iter()
        .filter(|family| capture.requests(family))
        .collect();
    let (report, root) = match open(capture, input) {
        Ok(open) => open,
        Err(detail) => return gap(output, &asked, None, None, detail),
    };
    output
        .collected
        .extend(asked.iter().map(|family| family.kind.to_string()));
    let functions = Functions::of(capture.code, "python");
    let (mut unattributed, mut without_test) = (0, 0);
    for (path, file) in captured_files(capture, &report, &root, &asked, output) {
        let found = file_rows(capture, &asked, &functions, &path, file, output);
        unattributed += found.0;
        without_test += found.1;
    }
    if without_test > 0 {
        let detail = format!(
            "Python functions with records of setup or teardown and none that names a test: {without_test}. No test is listed for them."
        );
        gap(output, &[PYTHON_TESTS], None, None, detail);
    }
    if unattributed > 0 {
        gap(
            output,
            &[PYTHON_TESTS],
            None,
            None,
            format!(
                "{unattributed} recorded Python contexts name no test; the tests listed may be incomplete."
            ),
        );
    }
}

/// The report and its root, once both are known to describe the captured commit.
fn open(capture: &Capture<'_>, input: &CoverageInput) -> Result<(Rc<Value>, String), String> {
    let path = &input.path;
    let Some(extra) = capture.inputs.extra else {
        return Err(format!("No host reads the Python coverage in {path}."));
    };
    let root = checked_root(capture.head.revision.as_deref(), input, "Python coverage")?;
    let report = extra
        .host
        .measured_json(path)
        .map_err(|error| format!("Failed to load Python coverage from {path}: {error}"))?;
    if report["meta"]["format"].as_u64() != Some(3) || !report["files"].is_object() {
        return Err(format!(
            "{path} is not a coverage.py JSON report of format 3."
        ));
    }
    Ok((report, root))
}

/// The report's entries for captured files. Its paths are absolute or relative to the root.
fn captured_files<'r>(
    capture: &Capture<'_>,
    report: &'r Value,
    root: &str,
    asked: &[Family],
    output: &mut ProviderOutput,
) -> BTreeMap<String, &'r Value> {
    let mut found = BTreeMap::<String, Vec<&Value>>::new();
    for (key, file) in report["files"].as_object().into_iter().flatten() {
        let slashed = key.replace('\\', "/");
        let absolute = slashed.starts_with('/') || slashed.get(1..3) == Some(":/");
        let full = if absolute {
            slashed
        } else {
            format!("{root}/{slashed}")
        };
        let Some(path) = strip_root(&full, root) else {
            let detail = format!("Coverage path {key} is outside root {root}.");
            gap(output, asked, None, None, detail);
            continue;
        };
        if !capture.head.files.contains_key(&path) {
            let detail = format!("Coverage path {path} is not in captured sources.");
            gap(output, asked, Some(&path), None, detail);
            continue;
        }
        found.entry(path).or_default().push(file);
    }
    let mut files = BTreeMap::new();
    for (path, entries) in found {
        if let [file] = entries[..] {
            files.insert(path, file);
        } else {
            let detail = format!("Several coverage entries name {path}.");
            gap(output, asked, Some(&path), None, detail);
        }
    }
    files
}

/// Adds the rows of one file. Returns how many of its contexts name no test, and how many of its
/// functions have records of setup or teardown and none that names a test.
fn file_rows(
    capture: &Capture<'_>,
    asked: &[Family],
    functions: &Functions<'_>,
    path: &str,
    file: &Value,
    output: &mut ProviderOutput,
) -> (usize, usize) {
    let Some(reported) = file["functions"].as_object() else {
        let detail = format!("The coverage of {path} lists no functions.");
        gap(output, asked, Some(path), None, detail);
        return (0, 0);
    };
    let mut recorded = file
        .get("contexts")
        .filter(|_| capture.requests(&PYTHON_TESTS));
    if recorded.is_none() && capture.requests(&PYTHON_TESTS) {
        let detail = format!(
            "The coverage of {path} holds no test contexts; record them with pytest --cov-context=test and export with coverage json --show-contexts."
        );
        gap(output, &[PYTHON_TESTS], Some(path), None, detail);
    }
    let (mut unattributed, mut without_test, mut unrecorded) = (0, 0, 0);
    // The function named "" stands for the lines outside every function.
    for (name, region) in reported.iter().filter(|(name, _)| !name.is_empty()) {
        let Some(entity) = functions.named(path, name) else {
            let detail = format!("{name} in {path} is not exactly one captured Python function.");
            gap(output, asked, Some(path), None, detail);
            continue;
        };
        let (executed, missing) = match region_lines(region, &entity.location) {
            Ok(lines) => lines,
            Err(why) => {
                let detail = format!("{why} for {name} in {path}.");
                gap(output, asked, Some(path), Some(&entity.id), detail);
                continue;
            }
        };
        if capture.requests(&PYTHON) {
            let attrs = json!({
                "joinKey": entity.id,
                "coveredLines": executed.len(),
                "missingLines": missing.len(),
            });
            output.entities.push(row(PYTHON, entity, attrs));
        }
        let Some(all) = recorded else {
            continue;
        };
        match contexts::tests_of(&executed, Some(all)) {
            Ok(found) => {
                unattributed += found.unattributed;
                unrecorded += found.unrecorded;
                let named = found.unattributed == 0 && found.unrecorded == 0;
                // Without a known test, anything else that ran the lines is unknown, not zero tests.
                if found.tests.is_empty() && named && found.fixtures {
                    without_test += 1;
                } else if !found.tests.is_empty() || named {
                    let attrs = json!({
                        "joinKey": entity.id,
                        "testCount": found.tests.len(),
                        "tests": found.tests,
                    });
                    output.entities.push(row(PYTHON_TESTS, entity, attrs));
                }
            }
            Err(detail) => {
                gap(output, &[PYTHON_TESTS], Some(path), None, detail);
                recorded = None;
            }
        }
    }
    if unrecorded > 0 {
        let detail = format!(
            "{unrecorded} executed lines of functions in {path} have no record of contexts; the tests listed may be incomplete."
        );
        gap(output, &[PYTHON_TESTS], Some(path), None, detail);
    }
    (unattributed, without_test)
}

/// The lines that ran and the lines that did not, without the excluded ones.
fn region_lines(region: &Value, at: &EngineLocation) -> Result<Lines, &'static str> {
    let lines = |field: &str| -> Option<BTreeSet<u32>> {
        region[field]
            .as_array()?
            .iter()
            .map(|line| u32::try_from(line.as_u64()?).ok().filter(|&n| n > 0))
            .collect()
    };
    let excluded = match region.get("excluded_lines") {
        Some(_) => lines("excluded_lines"),
        None => Some(BTreeSet::new()),
    };
    let (Some(mut executed), Some(mut missing), Some(excluded)) =
        (lines("executed_lines"), lines("missing_lines"), excluded)
    else {
        return Err("Invalid coverage line lists");
    };
    let inside = at.line..=last_line(at).unwrap_or(0);
    let mut reported = executed.iter().chain(&missing).chain(&excluded);
    if !reported.all(|line| inside.contains(line)) {
        return Err("Lines outside the captured function are reported");
    }
    executed.retain(|line| !excluded.contains(line));
    missing.retain(|line| !excluded.contains(line));
    if !executed.is_disjoint(&missing) {
        return Err("Lines are reported both run and missed");
    }
    if executed.is_empty() && missing.is_empty() {
        return Err("No measured lines");
    }
    Ok((executed, missing))
}

fn row(family: Family, entity: &EngineEntity, attrs: Value) -> EngineEntity {
    EngineEntity {
        id: format!("{}:{}", family.kind, entity.id),
        provider: family.provider.into(),
        kind: "extension".into(),
        subkind: Some(family.kind.into()),
        name: entity.name.clone(),
        qualified_name: entity.qualified_name.clone(),
        exported: None,
        location: entity.location.clone(),
        certainty: "measured".into(),
        text: None,
        attrs: Some(attrs),
    }
}
