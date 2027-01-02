//! One stack a line, outermost frame first: `main (app.py:3);step (app.py:9) 12`.

use arch_engine_facts::connectors::exports::Functions;

use super::{Counts, function_at};

pub(super) fn read<'a>(
    text: &str,
    root: &str,
    functions: &Functions<'a>,
) -> Result<Counts<'a>, String> {
    let mut counts = Counts::default();
    let mut uncounted = 0;
    for line in text.lines().map(str::trim).filter(|line| !line.is_empty()) {
        let Some((stack, samples)) = split_count(line) else {
            uncounted += 1;
            continue;
        };
        let entity = stack
            .rsplit(';')
            .next()
            .and_then(frame)
            .and_then(|(name, path, line)| function_at(functions, root, path, line, name));
        counts.add(entity, samples)?;
    }
    if uncounted > 0 {
        counts.limits.push(format!(
            "Lines of the Python profile without a sample count, left out of every number: {uncounted}."
        ));
    }
    if uncounted == 0 && counts.total == 0 {
        counts
            .limits
            .push("The Python profile holds no samples.".into());
    }
    Ok(counts)
}

fn split_count(line: &str) -> Option<(&str, u64)> {
    let (stack, count) = line.rsplit_once(' ')?;
    Some((stack, count.parse().ok()?))
}

fn frame(value: &str) -> Option<(&str, &str, u32)> {
    let (name, location) = value.rsplit_once(" (")?;
    let (path, line) = location.strip_suffix(')')?.rsplit_once(':')?;
    Some((name.trim(), path, line.parse().ok()?))
}
