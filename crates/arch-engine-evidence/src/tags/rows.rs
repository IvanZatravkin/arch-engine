//! Rows of the three tag families.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use arch_engine_types::graph::ProviderOutput;
use arch_engine_types::graph::attach::Family;
use arch_engine_types::{EngineEntity, EngineLocation};
use serde_json::{Map, Value, json};

use super::attach::{AttachedTag, TargetKind};
use super::gaps::RESERVED_TAG_DIMENSIONS;
use super::{CODE_TAG, CODE_TAGS_BY_FILE, CODE_TAGS_BY_SYMBOL};

#[derive(Default)]
struct DimBag {
    features: BTreeSet<String>,
    topics: BTreeSet<String>,
    custom: BTreeMap<String, BTreeSet<String>>,
    tag_count: u32,
}

impl DimBag {
    fn record(&mut self, dimension: &str, value: &str) {
        self.tag_count = self.tag_count.saturating_add(1);
        match dimension {
            "feature" => {
                self.features.insert(value.to_string());
            }
            "topic" => {
                self.topics.insert(value.to_string());
            }
            other => {
                self.custom
                    .entry(other.to_string())
                    .or_default()
                    .insert(value.to_string());
            }
        }
    }

    fn into_attrs(self, join_key: &str, language: &'static str) -> Map<String, Value> {
        let mut attrs = Map::new();
        attrs.insert("joinKey".into(), json!(join_key));
        attrs.insert("features".into(), json!(self.features));
        attrs.insert("topics".into(), json!(self.topics));
        attrs.insert("tagCount".into(), json!(self.tag_count));
        attrs.insert("language".into(), json!(language));
        for (dim, values) in self.custom {
            if !RESERVED_TAG_DIMENSIONS.contains(&dim.as_str()) {
                attrs.insert(dim, json!(values));
            }
        }
        attrs
    }
}

struct SymbolSummary {
    symbol: Option<String>,
    location: EngineLocation,
    language: &'static str,
    bag: DimBag,
}

struct FileSummary {
    language: &'static str,
    bag: DimBag,
    file_features: BTreeSet<String>,
    file_topics: BTreeSet<String>,
    tagged_declarations: BTreeSet<String>,
}

/// Collects the rows of single tags and their summaries by symbol and file.
pub(super) struct Accumulator<'a> {
    code_ids: HashSet<&'a str>,
    known_files: HashSet<&'a str>,
    seen_ids: HashSet<String>,
    by_symbol: BTreeMap<String, SymbolSummary>,
    by_file: BTreeMap<String, FileSummary>,
    pub(super) output: ProviderOutput,
}

impl<'a> Accumulator<'a> {
    pub(super) fn new(
        code_ids: HashSet<&'a str>,
        known_files: HashSet<&'a str>,
        output: ProviderOutput,
    ) -> Self {
        Self {
            code_ids,
            known_files,
            seen_ids: HashSet::new(),
            by_symbol: BTreeMap::new(),
            by_file: BTreeMap::new(),
            output,
        }
    }

    pub(super) fn record_file(
        &mut self,
        file: &str,
        language: &'static str,
        rows: Vec<AttachedTag>,
    ) {
        let track_file = self.known_files.contains(file);
        for item in rows {
            let key = item
                .join_key
                .as_deref()
                .filter(|k| self.code_ids.contains(k));
            let row_id = unique_tag_id(file, &item, &self.code_ids, &mut self.seen_ids);
            let mut attrs = Map::new();
            attrs.insert("dimension".into(), json!(item.tag.dimension));
            attrs.insert("value".into(), json!(item.tag.value));
            attrs.insert("targetKind".into(), json!(item.target_kind.as_str()));
            attrs.insert("language".into(), json!(language));
            attrs.insert("tagLine".into(), json!(item.tag.tag_line));
            if let Some(ref sym) = item.symbol {
                attrs.insert("symbol".into(), json!(sym));
            }
            if let Some(exported) = item.exported {
                attrs.insert("exported".into(), json!(exported));
            }
            if let Some(k) = key {
                attrs.insert("joinKey".into(), json!(k));
            }
            let name = item.symbol.clone().unwrap_or_else(|| file.to_string());
            let ent = ext_entity(row_id, CODE_TAG, Some(name), item.location.clone(), attrs);
            self.output.entities.push(ent);

            let is_decl = matches!(
                item.target_kind,
                TargetKind::Declaration | TargetKind::Member
            );
            if is_decl && let Some(k) = key {
                let sym = self
                    .by_symbol
                    .entry(k.to_string())
                    .or_insert_with(|| SymbolSummary {
                        symbol: item.symbol.clone(),
                        location: item.location.clone(),
                        language,
                        bag: DimBag::default(),
                    });
                sym.bag.record(&item.tag.dimension, &item.tag.value);
            }
            if track_file {
                let fs = self
                    .by_file
                    .entry(file.to_string())
                    .or_insert_with(|| FileSummary {
                        language,
                        bag: DimBag::default(),
                        file_features: BTreeSet::new(),
                        file_topics: BTreeSet::new(),
                        tagged_declarations: BTreeSet::new(),
                    });
                fs.bag.record(&item.tag.dimension, &item.tag.value);
                if item.target_kind == TargetKind::File {
                    if item.tag.dimension == "feature" {
                        fs.file_features.insert(item.tag.value.clone());
                    } else if item.tag.dimension == "topic" {
                        fs.file_topics.insert(item.tag.value.clone());
                    }
                }
                if is_decl && let Some(k) = key {
                    fs.tagged_declarations.insert(k.to_string());
                }
            }
        }
    }

    pub(super) fn finish(mut self) -> ProviderOutput {
        for (join_key, summary) in self.by_symbol {
            let attrs = summary.bag.into_attrs(&join_key, summary.language);
            let id = format!("code-tags-by-symbol:{join_key}");
            let ent = ext_entity(
                id,
                CODE_TAGS_BY_SYMBOL,
                summary.symbol,
                summary.location,
                attrs,
            );
            self.output.entities.push(ent);
        }
        for (file, summary) in self.by_file {
            let mut attrs = summary.bag.into_attrs(&file, summary.language);
            attrs.insert("fileFeatures".into(), json!(summary.file_features));
            attrs.insert("fileTopics".into(), json!(summary.file_topics));
            attrs.insert(
                "taggedDeclarations".into(),
                json!(summary.tagged_declarations.len() as u32),
            );
            let loc = EngineLocation {
                file: file.clone(),
                line: 1,
                column: 1,
                end_line: None,
                end_column: None,
            };
            let id = format!("code-tags-by-file:{file}");
            let ent = ext_entity(id, CODE_TAGS_BY_FILE, Some(file), loc, attrs);
            self.output.entities.push(ent);
        }
        self.output
    }
}

fn unique_tag_id(
    file: &str,
    item: &AttachedTag,
    code_ids: &HashSet<&str>,
    seen_ids: &mut HashSet<String>,
) -> String {
    let base = format!(
        "code-tag:{file}:{}:{}:{}",
        item.tag.tag_line, item.tag.dimension, item.tag.value
    );
    if !code_ids.contains(base.as_str()) && seen_ids.insert(base.clone()) {
        return base;
    }
    let mut dup_idx = 1usize;
    loop {
        let candidate = format!("{base}:{dup_idx}");
        if !code_ids.contains(candidate.as_str()) && seen_ids.insert(candidate.clone()) {
            return candidate;
        }
        dup_idx += 1;
    }
}

fn ext_entity(
    id: String,
    family: Family,
    name: Option<String>,
    location: EngineLocation,
    attrs: Map<String, Value>,
) -> EngineEntity {
    EngineEntity {
        id,
        provider: family.provider.into(),
        kind: "extension".into(),
        subkind: Some(family.kind.into()),
        name,
        qualified_name: None,
        exported: None,
        location,
        certainty: "syntax".into(),
        text: None,
        attrs: Some(Value::Object(attrs)),
    }
}
