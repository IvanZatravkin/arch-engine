//! The JSON of https://www.speedscope.app, of which the type `sampled` is read.

use std::collections::BTreeSet;

use arch_engine_facts::connectors::exports::Functions;
use serde_json::Value;

use super::{Counts, function_at};

pub(super) fn read<'a>(
    text: &str,
    root: &str,
    functions: &Functions<'a>,
) -> Result<Counts<'a>, String> {
    let export: Value = serde_json::from_str(text).map_err(|error| format!("{error}."))?;
    let (Some(frames), Some(profiles)) = (
        export["shared"]["frames"].as_array(),
        export["profiles"].as_array(),
    ) else {
        return Err("the JSON is no speedscope export with frames and profiles.".into());
    };
    let mut counts = Counts::default();
    let mut unsupported = BTreeSet::new();
    for (index, profile) in profiles.iter().enumerate() {
        let kind = profile["type"].as_str().unwrap_or("<missing>");
        if kind != "sampled" {
            unsupported.insert(kind);
            continue;
        }
        let samples = profile["samples"]
            .as_array()
            .ok_or_else(|| format!("sampled profile {index} has no samples list."))?;
        for stack in samples {
            let entity = stack
                .as_array()
                .and_then(|stack| frames.get(usize::try_from(stack.last()?.as_u64()?).ok()?))
                .and_then(|frame| {
                    let line = u32::try_from(frame["line"].as_u64()?).ok()?;
                    let (file, name) = (frame["file"].as_str()?, frame["name"].as_str()?);
                    function_at(functions, root, file, line, name)
                });
            counts.add(entity, 1)?;
        }
    }
    if unsupported.is_empty() && counts.total == 0 {
        counts
            .limits
            .push("The Python profile holds no samples.".into());
    }
    for kind in unsupported {
        counts.limits.push(format!(
            "Python profile type {kind} is not sampled and was not counted."
        ));
    }
    Ok(counts)
}
