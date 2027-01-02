//! Rust functions and calls by the bare name that the source writes.

use std::collections::HashMap;

use arch_engine_engine::graph::Engine;
use arch_engine_types::{EngineEntity, EngineRelation};
use serde_json::Value;

/// `use path::from as to` at `site`.
pub(super) struct Rename<'a> {
    pub(super) from: &'a str,
    pub(super) to: &'a str,
    pub(super) site: &'a EngineEntity,
}

pub(super) struct RustNames<'a> {
    calls: HashMap<&'a str, Vec<&'a EngineRelation>>,
    functions: HashMap<&'a str, Vec<&'a EngineEntity>>,
    pub(super) renames: Vec<Rename<'a>>,
}

impl<'a> RustNames<'a> {
    pub(super) fn read(engine: &'a Engine) -> Self {
        let mut names = Self {
            calls: HashMap::new(),
            functions: HashMap::new(),
            renames: Vec::new(),
        };
        for entity in engine.all_entities() {
            if is_function(entity)
                && let Some(name) = bare_name(entity)
            {
                names.functions.entry(name).or_default().push(entity);
            }
            names.renames.extend(rename(entity));
        }
        let rust = |call: &&EngineRelation| call.location.file.ends_with(".rs");
        for call in engine.relations(&["calls"]).filter(rust) {
            if let Some(name) = called_name(engine, call) {
                names.calls.entry(name).or_default().push(call);
            }
        }
        names
    }

    pub(super) fn calls(&self, name: &str) -> &[&'a EngineRelation] {
        self.calls.get(name).map_or(&[], Vec::as_slice)
    }

    pub(super) fn functions(&self, name: &str) -> &[&'a EngineEntity] {
        self.functions.get(name).map_or(&[], Vec::as_slice)
    }
}

fn rename(site: &EngineEntity) -> Option<Rename<'_>> {
    let to = attr(&site.attrs, "renamedTo")?;
    let path = attr(&site.attrs, "targetPath")?;
    let from = path.trim_end_matches("::self").rsplit("::").next()?;
    Some(Rename {
        from: plain(from),
        to: plain(to),
        site,
    })
}

/// A macro call names a macro, not a function.
fn called_name<'a>(engine: &'a Engine, call: &'a EngineRelation) -> Option<&'a str> {
    let start = engine.entity(&call.from)?;
    if attr(&start.attrs, "callKind") == Some("macro") {
        return None;
    }
    let text = start.text.as_deref().or(call.to_text.as_deref())?;
    Some(last_name(text))
}

pub(super) fn is_function(entity: &EngineEntity) -> bool {
    entity.location.file.ends_with(".rs")
        && matches!(entity.subkind.as_deref(), Some("function" | "method"))
}

fn plain(name: &str) -> &str {
    name.strip_prefix("r#").unwrap_or(name)
}

pub(super) fn bare_name(entity: &EngineEntity) -> Option<&str> {
    entity.name.as_deref().map(plain)
}

pub(super) fn attr<'a>(attrs: &'a Option<Value>, key: &str) -> Option<&'a str> {
    attrs.as_ref()?.get(key)?.as_str()
}

/// `send` in `self.link.send`, `Link::send::<u8>` and `r#send`.
fn last_name(text: &str) -> &str {
    let mut text = text.trim_end();
    if text.ends_with('>') {
        let mut depth = 0;
        let open = text.char_indices().rev().find(|(at, c)| {
            depth += match c {
                '>' if !text[..*at].ends_with('-') => 1,
                '<' => -1,
                _ => 0,
            };
            depth == 0
        });
        text = open.map_or(text, |(at, _)| text[..at].trim_end_matches(':').trim_end());
    }
    let start = text
        .rfind(|c: char| c != '_' && !c.is_alphanumeric())
        .map_or(0, |at| {
            at + text[at..].chars().next().map_or(1, char::len_utf8)
        });
    &text[start..]
}
