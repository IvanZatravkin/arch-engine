use serde_json::Value;
use std::collections::BTreeSet;

pub(super) struct Contexts {
    pub tests: Vec<String>,
    pub unattributed: usize,
    /// Whether the setup or teardown of a test ran one of the lines.
    pub fixtures: bool,
    /// Executed lines without a record. A record may be empty.
    pub unrecorded: usize,
}

pub(super) fn tests_of(
    executed: &BTreeSet<u32>,
    contexts: Option<&Value>,
) -> Result<Contexts, String> {
    let Some(contexts) = contexts else {
        return Ok(Contexts {
            tests: Vec::new(),
            unattributed: 0,
            fixtures: false,
            unrecorded: executed.len(),
        });
    };
    let contexts = contexts
        .as_object()
        .ok_or_else(|| "Python test contexts must be an object.".to_owned())?;
    let mut tests = BTreeSet::new();
    let mut unattributed = BTreeSet::new();
    let mut fixtures = false;
    let mut unrecorded = executed.clone();
    for (line, labels) in contexts {
        let line_number = line
            .parse::<u32>()
            .ok()
            .filter(|number| *number > 0 && line.bytes().all(|byte| byte.is_ascii_digit()))
            .ok_or_else(|| {
                format!("Python test contexts key `{line}` must be a positive line number.")
            })?;
        unrecorded.remove(&line_number);
        let labels = labels.as_array().ok_or_else(|| {
            format!("Python test contexts value for line `{line}` must be a list.")
        })?;
        for (index, label) in labels.iter().enumerate() {
            let label = label.as_str().ok_or_else(|| {
                format!("Python test contexts label {index} for line `{line}` must be text.")
            })?;
            if !executed.contains(&line_number) || label.is_empty() {
                continue;
            }
            match label.rsplit_once('|') {
                Some((node_id, "run")) => {
                    tests.insert(node_id.to_owned());
                }
                Some((_, "setup" | "teardown")) => fixtures = true,
                _ => {
                    unattributed.insert(label.to_owned());
                }
            }
        }
    }
    Ok(Contexts {
        tests: tests.into_iter().collect(),
        unattributed: unattributed.len(),
        fixtures,
        unrecorded: unrecorded.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::tests_of;
    use serde_json::{Value, json};
    use std::collections::BTreeSet;

    fn lines(lines: &[u32]) -> BTreeSet<u32> {
        lines.iter().copied().collect()
    }

    fn error(contexts: Value) -> String {
        tests_of(&lines(&[1]), Some(&contexts)).err().unwrap()
    }

    #[test]
    fn missing_contexts_are_empty() {
        let contexts = tests_of(&lines(&[1]), None).unwrap();
        assert!(contexts.tests.is_empty());
        assert_eq!(contexts.unattributed, 0);
    }

    #[test]
    fn test_ids_are_sorted_and_deduplicated_across_lines() {
        let contexts = json!({
            "1": ["test_z|run", "test_a|run"],
            "2": ["test_z|run"]
        });
        let result = tests_of(&lines(&[1, 2]), Some(&contexts)).unwrap();
        assert_eq!(result.tests, ["test_a", "test_z"]);
        assert_eq!(result.unattributed, 0);
    }

    #[test]
    fn test_id_is_split_at_the_last_separator() {
        let contexts = json!({"1": ["test_a[x|y]|run"]});
        let result = tests_of(&lines(&[1]), Some(&contexts)).unwrap();
        assert_eq!(result.tests, ["test_a[x|y]"]);
    }

    #[test]
    fn setup_teardown_and_empty_labels_are_ignored() {
        let contexts = json!({"1": ["test_a|setup", "test_a|teardown", ""]});
        let result = tests_of(&lines(&[1]), Some(&contexts)).unwrap();
        assert!(result.tests.is_empty());
        assert_eq!(result.unattributed, 0);
    }

    #[test]
    fn distinct_labels_without_a_run_phase_are_unattributed() {
        let contexts = json!({"1": ["legacy", "legacy", "test_a|call"]});
        let result = tests_of(&lines(&[1]), Some(&contexts)).unwrap();
        assert!(result.tests.is_empty());
        assert_eq!(result.unattributed, 2);
    }

    #[test]
    fn labels_on_unexecuted_lines_do_not_contribute() {
        let contexts = json!({"1": ["test_a|run", "legacy"], "2": ["test_b|run", "other"]});
        let result = tests_of(&lines(&[1]), Some(&contexts)).unwrap();
        assert_eq!(result.tests, ["test_a"]);
        assert_eq!(result.unattributed, 1);
    }

    #[test]
    fn invalid_shapes_name_their_location() {
        assert_eq!(error(json!([])), "Python test contexts must be an object.");
        assert_eq!(
            error(json!({"0": []})),
            "Python test contexts key `0` must be a positive line number."
        );
        assert_eq!(
            error(json!({"line": []})),
            "Python test contexts key `line` must be a positive line number."
        );
        assert_eq!(
            error(json!({"1": "test_a|run"})),
            "Python test contexts value for line `1` must be a list."
        );
        assert_eq!(
            error(json!({"1": [7]})),
            "Python test contexts label 0 for line `1` must be text."
        );
    }
}
