//! arch-engine `tree-sitter/python/`: imports and calls resolved from extracted scopes.

use std::collections::HashMap;

use tree_sitter::Node;

use super::node::Source;
use arch_engine_types::EngineSnapshot;
use arch_engine_types::ts_types::{EngineEntity, EngineRelation};

mod builtins;
mod calls;
pub(super) mod exports;
mod extract_imports;
mod extract_scopes;
mod imports;
mod roots;
mod uses;

/// What resolution needs from one file, owned so the tree can be dropped.
pub(super) struct Extracted {
    scopes: extract_scopes::Scopes,
    calls: Vec<extract_scopes::Call>,
    imports: Vec<extract_imports::Import>,
    /// Only for the `__init__.py` of a package.
    reads: Option<Vec<uses::Read>>,
}

pub(super) fn extract(root: Node<'_>, source: &Source, file: &str) -> Extracted {
    let (mut extracted, scope_of) = extract_scopes::extract(root, source);
    if file.rsplit('/').next() == Some("__init__.py") {
        extracted.reads = Some(uses::reads(root, source, &extracted, scope_of));
    }
    extracted
}

/// What an assignment gives its name, as far as its text settles it: `"function"` or `"value"`.
pub(super) fn value_kind(assignment: Node<'_>) -> Option<&'static str> {
    let mut value = assignment.child_by_field_name("right")?;
    while value.kind() == "parenthesized_expression" {
        value = value.named_child(0)?;
    }
    if value.kind() == "unary_operator" {
        value = value
            .child_by_field_name("argument")
            .filter(|number| matches!(number.kind(), "integer" | "float"))?;
    }
    match value.kind() {
        "lambda" => Some("function"),
        "integer"
        | "float"
        | "string"
        | "concatenated_string"
        | "true"
        | "false"
        | "none"
        | "list"
        | "dictionary"
        | "set"
        | "tuple"
        | "expression_list" => Some("value"),
        _ => None,
    }
}

pub(super) fn resolve(
    files: &[(&str, Option<&Extracted>)],
    entities: &[EngineEntity],
    modules: &HashMap<String, String>,
    snapshot: &EngineSnapshot,
) -> Vec<EngineRelation> {
    let mut by_file: HashMap<&str, Vec<&EngineEntity>> = HashMap::new();
    for entity in entities {
        by_file
            .entry(entity.location.file.as_str())
            .or_default()
            .push(entity);
    }
    let extracted: Vec<(&str, &Extracted)> = files
        .iter()
        .filter_map(|&(file, facts)| Some((file, facts?)))
        .collect();
    let resolver = imports::Resolver::new(&extracted, &by_file, modules, snapshot);
    let (mut relations, bindings) = resolver.resolve_imports(&extracted);
    let facts: HashMap<&str, &Extracted> = extracted.iter().copied().collect();
    for relation in &mut relations {
        let file = relation.location.file.as_str();
        if let Some((&file, facts)) = facts.get_key_value(file) {
            uses::note(relation, facts, &bindings[file]);
        }
    }
    // File order is entity order: every captured file has its module entity first.
    for &(file, facts) in files {
        calls::resolve_file(
            &resolver,
            file,
            facts,
            bindings.get(file).map(Vec::as_slice),
            by_file.get(file).map_or(&[][..], Vec::as_slice),
            &mut relations,
        );
    }
    relations
}
