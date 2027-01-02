//! What every measurement file that a caller names has in common: its root, its revision and how
//! its functions are found.

use std::collections::HashMap;

use arch_engine_types::graph::ProviderOutput;
use arch_engine_types::{EngineEntity, EngineLocation};
use serde::{Deserialize, Deserializer, de::Error};

use crate::util::slash;

// @topic external-input-connectors
pub fn function_entity(entity: &EngineEntity) -> bool {
    matches!(
        (entity.kind.as_str(), entity.subkind.as_deref()),
        ("declaration", Some("function"))
            | (
                "member",
                Some(
                    "function"
                        | "method"
                        | "constructor"
                        | "singleton-method"
                        | "getter"
                        | "setter"
                )
            )
    )
}

// @topic external-input-connectors
// Engine spans end exclusively. Column one is the start of the next line.
pub fn last_line(at: &EngineLocation) -> Option<u32> {
    let (end, column) = at.end_line.zip(at.end_column)?;
    if at.line == 0 || at.column == 0 || column == 0 || (end, column) <= (at.line, at.column) {
        return None;
    }
    Some(end - u32::from(column == 1))
}

// @topic external-input-connectors
pub fn nonblank<'de, D: Deserializer<'de>>(input: D) -> Result<String, D::Error> {
    let text = String::deserialize(input)?;
    if text.trim().is_empty() {
        return Err(D::Error::custom(
            "Table metadata and coverage input fields must be nonblank.",
        ));
    }
    Ok(text)
}

// @topic external-input-connectors
/// A coverage export the caller names; the host reads it when a query asks for it.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CoverageInput {
    #[serde(deserialize_with = "nonblank")]
    pub path: String,
    #[serde(deserialize_with = "nonblank")]
    pub root: String,
    #[serde(deserialize_with = "nonblank")]
    pub revision: String,
}

// @topic external-input-connectors
/// The normalised root of an export measured at the captured head.
pub fn checked_root(
    head: Option<&str>,
    input: &CoverageInput,
    kind: &str,
) -> Result<String, String> {
    match head {
        Some(rev) if !rev.is_empty() && rev == input.revision => {}
        Some(rev) => {
            return Err(format!(
                "Coverage revision {} for {} does not match head revision {rev}.",
                input.revision, kind
            ));
        }
        None => {
            return Err(format!(
                "No captured head revision to verify {} ({}).",
                kind, input.path
            ));
        }
    }
    normalize_path(&input.root)
        .filter(|root| is_absolute_norm(root))
        .ok_or_else(|| format!("Invalid coverage root {:?} for {}.", input.root, kind))
}

fn is_absolute_norm(path: &str) -> bool {
    let b = path.as_bytes();
    path.starts_with('/')
        || (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'/')
}

// @topic external-input-connectors
pub fn normalize_path(raw: &str) -> Option<String> {
    if raw.trim().is_empty() || raw.contains('\0') {
        return None;
    }
    let s = slash(raw);
    let b = s.as_bytes();
    let (prefix, rest) = if let Some(tail) = s.strip_prefix('/') {
        ("/", tail)
    } else if b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'/' {
        (&s[..2], &s[3..])
    } else {
        ("", s.as_str())
    };
    let mut parts = Vec::new();
    for seg in rest.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other),
        }
    }
    let joined = parts.join("/");
    if prefix == "/" {
        Some(format!("/{joined}"))
    } else if !prefix.is_empty() {
        Some(format!("{prefix}/{joined}"))
    } else {
        (!joined.is_empty()).then_some(joined)
    }
}

// @topic external-input-connectors
pub fn strip_root(raw_path: &str, norm_root: &str) -> Option<String> {
    let norm = normalize_path(raw_path)?;
    let rel = if norm_root == "/" || norm_root.ends_with('/') {
        norm.strip_prefix(norm_root)?
    } else {
        norm.strip_prefix(norm_root)?.strip_prefix('/')?
    };
    (!rel.is_empty()).then(|| rel.to_string())
}

// @topic external-input-connectors
/// The functions and methods of one language, by file.
pub struct Functions<'a>(HashMap<&'a str, Vec<&'a EngineEntity>>);

impl<'a> Functions<'a> {
    // @topic external-input-connectors
    pub fn of(code: &'a [ProviderOutput], provider: &str) -> Self {
        let mut files = HashMap::<_, Vec<_>>::new();
        for output in code.iter().filter(|p| p.provider == provider) {
            for entity in output.entities.iter().filter(|e| function_entity(e)) {
                files
                    .entry(entity.location.file.as_str())
                    .or_default()
                    .push(entity);
            }
        }
        Self(files)
    }

    // @topic external-input-connectors
    pub fn named(&self, file: &str, qualified: &str) -> Option<&'a EngineEntity> {
        let mut found = self
            .0
            .get(file)?
            .iter()
            .copied()
            .filter(|e| e.qualified_name.as_deref() == Some(qualified));
        found.next().filter(|_| found.next().is_none())
    }

    // @topic external-input-connectors
    /// A sampled frame identifies a line, not a column. Equal spans are ambiguous.
    pub fn around(&self, file: &str, line: u32, name: &str) -> Option<&'a EngineEntity> {
        let spans = self.0.get(file)?.iter().copied().filter_map(|entity| {
            let at = &entity.location;
            let end = last_line(at)?;
            (entity.name.as_deref() == Some(name) && (at.line..=end).contains(&line))
                .then_some((end - at.line, entity))
        });
        let mut best = None;
        let mut width = u32::MAX;
        for (size, entity) in spans {
            if size < width {
                best = Some(entity);
                width = size;
            } else if size == width {
                best = None;
            }
        }
        best
    }
}
