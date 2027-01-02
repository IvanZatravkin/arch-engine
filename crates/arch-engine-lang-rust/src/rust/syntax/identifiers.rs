// @topic syntax-tree-extraction
/// A name as the source writes it, without `r#`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RustIdentifier<'a> {
    pub name: &'a str,
    /// Written as `x.name(..)`, `x.name::<..>(..)` or `path::name`, as a trait's method is used.
    pub member: bool,
    /// The last name of a path in `pub use`, or its new name: the file only passes it on.
    pub reexported: bool,
}

// @topic syntax-tree-extraction
/// Every identifier and keyword outside comments and literals, also inside macro calls, which a
/// syntax tree keeps as loose tokens. Lifetimes and labels are left out.
pub fn rust_identifiers(source: &str) -> Vec<RustIdentifier<'_>> {
    let mut found = Vec::new();
    let (mut at, mut in_reexport) = (0, false);
    while let Some(next) = source[at..].chars().next() {
        let rest = &source[at..];
        at += if rest.starts_with("//") {
            rest.find('\n').unwrap_or(rest.len())
        } else if rest.starts_with("/*") {
            block_comment(rest)
        } else if next == '"' {
            quoted(rest, '"')
        } else if next == '\'' {
            char_or_lifetime(rest)
        } else if next.is_ascii_digit() {
            word(rest)
        } else if let Some(length) = raw_string(rest) {
            length
        } else if next == '_' || next.is_alphabetic() {
            let raw = if rest.starts_with("r#") { 2 } else { 0 };
            let end = raw + word(&rest[raw..]);
            let name = &rest[raw..end];
            if !name.is_empty() {
                let (before, after) = (source[..at].trim_end(), rest[end..].trim_start());
                in_reexport |= name == "use" && raw == 0 && ends_with_visibility(before);
                found.push(RustIdentifier {
                    name,
                    member: is_member(before, after),
                    reexported: in_reexport && !after.starts_with("::"),
                });
            }
            end
        } else {
            in_reexport &= next.is_whitespace() || "{:,*}".contains(next);
            next.len_utf8()
        };
    }
    found
}

/// After `pub` or `pub(..)`.
fn ends_with_visibility(before: &str) -> bool {
    let restricted = before
        .strip_suffix(')')
        .and_then(|open| open.rsplit_once('('));
    let visibility = restricted.map_or(before, |(visibility, _)| visibility.trim_end());
    visibility.ends_with("pub")
}

fn is_member(before: &str, after: &str) -> bool {
    let called = after.starts_with('(') || after.starts_with("::");
    before.ends_with("::") || (called && before.ends_with('.') && !before.ends_with(".."))
}

fn word(rest: &str) -> usize {
    rest.find(|c: char| c != '_' && !c.is_alphanumeric())
        .unwrap_or(rest.len())
}

/// Block comments nest.
fn block_comment(rest: &str) -> usize {
    let (mut at, mut depth) = (2, 1);
    while depth > 0 {
        let Some(mark) = rest[at..].find(['/', '*']) else {
            return rest.len();
        };
        at += mark;
        let step = match rest[at..].get(..2) {
            Some("/*") => 1,
            Some("*/") => -1,
            _ => 0,
        };
        depth += step;
        at += if step == 0 { 1 } else { 2 };
    }
    at
}

fn quoted(rest: &str, quote: char) -> usize {
    let mut escaped = false;
    for (at, c) in rest.char_indices().skip(1) {
        if !escaped && c == quote {
            return at + 1;
        }
        escaped = c == '\\' && !escaped;
    }
    rest.len()
}

fn char_or_lifetime(rest: &str) -> usize {
    let mut after = rest.chars().skip(1);
    match (after.next(), after.next()) {
        (Some('\\'), _) | (Some(_), Some('\'')) => quoted(rest, '\''),
        _ => 1 + word(&rest[1..]),
    }
}

/// `r"..."`, `br#"..."#` and the other raw strings; also `b"..."`, whose prefix is no name.
fn raw_string(rest: &str) -> Option<usize> {
    let (prefix, after) = ["br", "cr", "r", "b", "c"].into_iter().find_map(|prefix| {
        let after = rest.strip_prefix(prefix)?;
        after
            .starts_with(['"', '#', '\''])
            .then_some((prefix, after))
    })?;
    let hashes = after.len() - after.trim_start_matches('#').len();
    let text = &after[hashes..];
    if !prefix.ends_with('r') {
        return (hashes == 0).then_some(prefix.len());
    }
    let text = text.strip_prefix('"')?;
    let end = format!("\"{}", "#".repeat(hashes));
    let length = text.find(&end).map_or(text.len(), |at| at + end.len());
    Some(prefix.len() + hashes + 1 + length)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reexport_passes_on_the_last_name_of_each_path() {
        let source = "pub use a::{b::C, d::*, E as F}; pub(in x::y) use G::H; use i::J; \
            m!(pub use $k::L; pub use M $n O); pub fn p() -> impl Q + use<'r, S> {}";
        let names = rust_identifiers(source);
        let passed_on = names.iter().filter(|found| found.reexported);
        let names: Vec<_> = passed_on.map(|found| found.name).collect();
        assert_eq!(names.join(" "), "use C E as F use H use use M");
    }

    #[test]
    fn names_are_read_outside_comments_and_literals() {
        let source = r####"// no
/* no /* no */ no */ use a::r#type; 'outer: x.call(b'n', '\'', 'é', "no \" no", r#"no " no"#, 1u8);
m!(y . go::<T>() b"no" br##"no"# no"## 0..end <'a>) z.field é"####;
        let names: Vec<String> = rust_identifiers(source)
            .iter()
            .map(|found| format!("{}{}", found.name, if found.member { "()" } else { "" }))
            .collect();
        assert_eq!(
            names.join(" "),
            "use a type() x call() m y go() T end z field é"
        );
    }
}
