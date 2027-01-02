//! arch-engine's `globRegex` (`core/source-globs.js`), the dialect of its source globs and of
//! workspace and Cargo member patterns.

use regex::Regex;

use crate::snapshot::glob_match;

/// `.` of a JavaScript regex: anything but a line terminator.
const ANY: &str = r"[^\n\r\x{2028}\x{2029}]";

// @topic glob-matching
/// `None` where `globRegex` throws: a `{` that isn't closed, or a `*` inside braces that has
/// nothing to repeat. `ignores_case` says which lower-case extensions match in either case in a
/// pattern with a wildcard.
pub fn glob_regex(pattern: &str, ignores_case: impl Fn(&str) -> bool) -> Option<Regex> {
    let has_wildcard = pattern.contains(['*', '?', '{']);
    let either_case = |ext: &str| has_wildcard && ignores_case(&ext.to_ascii_lowercase());
    let mut expr = String::from("^");
    let mut i = 0;
    while let Some(ch) = pattern[i..].chars().next() {
        let rest = &pattern[i..];
        let after = &pattern[i + ch.len_utf8()..];
        if rest.starts_with("**/") {
            expr.push_str(&format!("(?:{ANY}*/)?"));
            i += 3;
            continue;
        }
        if rest.starts_with("**") {
            expr.push_str(&format!("{ANY}*"));
            i += 2;
            continue;
        }
        if ch == '?' {
            expr.push_str("[^/]");
        } else if ch == '*' {
            expr.push_str("[^/]*");
        } else if ch == '.' && either_case(after) {
            expr.push_str("\\.");
            expr.push_str(&suffix_in_either_case(after));
            break;
        } else if ch == '{' {
            let end = rest.find('}')?;
            let suffix = pattern[..i].ends_with('.') && end + 1 == rest.len();
            let choices: Vec<String> = (rest[1..end].split(','))
                .map(|choice| {
                    if suffix && either_case(choice) {
                        Some(suffix_in_either_case(choice))
                    } else {
                        // `*` stays a repeat here; Rust would accept a repeated one.
                        let bare = choice.starts_with('*') || choice.contains("**");
                        (!bare).then(|| escape(choice))
                    }
                })
                .collect::<Option<_>>()?;
            expr.push_str(&format!("(?:{})", choices.join("|")));
            i += end + 1;
            continue;
        } else {
            expr.push_str(&escape(&ch.to_string()));
        }
        i += ch.len_utf8();
    }
    expr.push('$');
    Regex::new(&expr).ok()
}

fn escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        if "|\\{}()[]^$+?.".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn suffix_in_either_case(ext: &str) -> String {
    let mut out = String::new();
    for c in ext.chars() {
        if c.is_ascii_alphabetic() {
            out.push('[');
            out.push(c.to_ascii_lowercase());
            out.push(c.to_ascii_uppercase());
            out.push(']');
        } else {
            out.push(c);
        }
    }
    out
}

// @topic glob-matching
/// `globRegex`; `None` where it throws.
pub fn source_glob(pattern: &str) -> Option<Regex> {
    glob_regex(pattern, arch_engine_types::languages::ignores_case)
}

// @topic glob-matching
/// The refusal of a list that only excludes: it would select nothing, whatever was meant.
pub fn check_file_patterns<'a>(
    patterns: impl IntoIterator<Item = &'a str>,
) -> Result<(), &'static str> {
    let mut patterns = patterns.into_iter().peekable();
    if patterns.peek().is_none() || patterns.any(|raw| !split(raw).0) {
        Ok(())
    } else {
        Err("Include at least one file pattern without a leading !.")
    }
}

/// Whether the entry excludes, and the pattern it names.
fn split(raw: &str) -> (bool, &str) {
    raw.strip_prefix('!')
        .map_or((false, raw), |body| (true, body))
}

/// Takes `(excluded, matches)` per entry. An exclusion wins wherever it stands in the list.
fn selected(hits: impl Iterator<Item = (bool, bool)>) -> bool {
    let mut found = false;
    for (excluded, matches) in hits {
        if matches {
            if excluded {
                return false;
            }
            found = true;
        }
    }
    found
}

// @topic glob-matching
/// A list of patterns over `glob_match`, where a leading `!` excludes.
pub fn path_matches(patterns: &[String], path: &str) -> bool {
    selected(patterns.iter().map(|raw| {
        let (excluded, body) = split(raw);
        (excluded, glob_match(body, path))
    }))
}

// @topic glob-matching
/// A list of source globs, compiled once, where a leading `!` excludes.
pub struct SourcePatterns(Vec<(bool, Regex)>);

impl SourcePatterns {
    pub fn new(raw: &[String]) -> Result<Self, String> {
        raw.iter()
            .map(|raw| {
                let (excluded, body) = split(raw);
                source_glob(body)
                    .map(|glob| (excluded, glob))
                    .ok_or_else(|| format!("Invalid source glob: {raw}"))
            })
            .collect::<Result<_, _>>()
            .map(Self)
    }

    pub fn is_match(&self, path: &str) -> bool {
        selected(
            self.0
                .iter()
                .map(|(excluded, glob)| (*excluded, glob.is_match(path))),
        )
    }
}

#[cfg(test)]
mod tests {
    /// Which extensions ignore case is arch-engine's `caseInsensitiveExtensions`: every registered
    /// one but TypeScript's. Expected answers from its `globRegex`.
    #[test]
    fn a_source_glob_ignores_extension_case_as_in_arch_engine() {
        for (pattern, path, expected) in [
            ("**/*.c", "a.C", true),
            ("**/*.wesl", "A.WESL", true),
            ("**/*.{kt,ts}", "a.KT", true),
            ("**/*.{kt,ts}", "a.TS", false),
            ("**/*.ts", "a.TS", false),
            ("src/a.c", "src/a.C", false),
            ("**/a?", "x\ny/ab", false),
        ] {
            let matcher = super::source_glob(pattern).unwrap();
            assert_eq!(matcher.is_match(path), expected, "{pattern} {path:?}");
        }
    }
}
