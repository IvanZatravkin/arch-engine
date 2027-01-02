//! Tags in Python files. The reader's syntax tree says what is a comment, so text in a string or a
//! docstring is never a tag. A comment behind code on its line is a remark about that line.

use std::collections::HashSet;

use arch_engine_types::graph::ProviderOutput;

use super::lex::{CommentKind, LexedFile, RawComment, TagLanguage, lex_file_for};

/// What the Python reader found, if there was one.
pub(super) struct PythonComments<'a> {
    reader: Option<&'a ProviderOutput>,
    universe: HashSet<&'a str>,
}

impl<'a> PythonComments<'a> {
    pub(super) fn of(code: &'a [ProviderOutput]) -> Self {
        let reader = code.iter().find(|p| TagLanguage::Python.is_read_by(p));
        let universe = reader
            .into_iter()
            .flat_map(|p| &p.universe)
            .map(String::as_str)
            .collect();
        Self { reader, universe }
    }

    /// The reader leaves folders of built files out on purpose, so their tags are not missing.
    pub(super) fn leaves_out(&self, language: TagLanguage, file: &str) -> bool {
        language == TagLanguage::Python && self.reader.is_some() && !self.universe.contains(file)
    }

    pub(super) fn lex(&self, file: &str, source: &str) -> Result<LexedFile, String> {
        let comments = self.of_file(file, source)?;
        let mut lexed = lex_file_for(file, TagLanguage::Python, source, comments)?;
        mark_header(source, &mut lexed);
        Ok(lexed)
    }

    /// Comments that have their line to themselves. A reader that is absent or failed is one gap for
    /// all files, which `report_missing_providers` gives.
    fn of_file(&self, file: &str, source: &str) -> Result<Vec<RawComment>, String> {
        let Some(reader) = self.reader.filter(|p| p.collected.contains("declaration")) else {
            return Ok(Vec::new());
        };
        let unread = |reason: &str| {
            let name = TagLanguage::Python.as_str();
            format!(
                "{name} provider not-collected for {file}: {reason}, so its code tags were not read."
            )
        };
        let Some(ranges) = reader.comments.get(file) else {
            return Err(unread("its comments are missing"));
        };
        // The syntax tree ends a line, and with it a comment, only at a line feed.
        if source
            .split('\r')
            .skip(1)
            .any(|rest| !rest.starts_with('\n'))
        {
            return Err(unread("a line ends with a single carriage return"));
        }
        Ok(ranges
            .iter()
            .map(|&(start, end)| RawComment {
                start_byte: start as usize,
                end_byte: end as usize,
                kind: CommentKind::Hash,
            })
            .filter(|comment| starts_line(source, comment.start_byte))
            .collect())
    }
}

fn starts_line(source: &str, at: usize) -> bool {
    let before = &source[..at];
    before[before.rfind('\n').map_or(0, |end| end + 1)..]
        .trim_start_matches('\u{FEFF}')
        .trim()
        .is_empty()
}

/// Whether a comment right above this line at the top of a file is about the file.
pub(super) fn is_file_directive(text: &str) -> bool {
    text.starts_with("import ") || text.starts_with("from ") || string_start(text).is_some()
}

/// The module docstring comes first in a Python file, so comments between it and the first statement
/// are still at the top.
fn mark_header(source: &str, lexed: &mut LexedFile) {
    let Some(end) = docstring_end(source) else {
        return;
    };
    let after = source[..end].matches('\n').count() + 1;
    for block in &mut lexed.blocks {
        let between = lexed.lines.get(after..block.start_line as usize - 1);
        let only_comments = between.unwrap_or_default().iter().all(|line| {
            let line = line.trim();
            line.is_empty() || line.starts_with('#')
        });
        if !only_comments {
            return;
        }
        block.at_top = true;
    }
}

/// The length of a string's opening, with its quote.
fn string_start(text: &str) -> Option<(usize, &'static str)> {
    let prefix = usize::from(text.starts_with(['r', 'R', 'u', 'U']));
    ["\"\"\"", "'''", "\"", "'"]
        .into_iter()
        .find(|quote| text[prefix..].starts_with(*quote))
        .map(|quote| (prefix + quote.len(), quote))
}

/// The byte after the string that is the file's first statement.
fn docstring_end(source: &str) -> Option<usize> {
    let mut at = source.len() - source.trim_start_matches('\u{FEFF}').len();
    loop {
        at += source[at..].len() - source[at..].trim_start().len();
        if !source[at..].starts_with('#') {
            break;
        }
        at += source[at..].find('\n')?;
    }
    let (open, quote) = string_start(&source[at..])?;
    let text = &source[at + open..];
    let mut escaped = false;
    let (length, _) = text.char_indices().find(|&(index, ch)| {
        let plain = !escaped;
        escaped = plain && ch == '\\';
        plain && text[index..].starts_with(quote)
    })?;
    let rest = text[length + quote.len()..].lines().next().unwrap_or("");
    let rest = rest.trim();
    (rest.is_empty() || rest.starts_with('#')).then_some(at + open + length + quote.len())
}
