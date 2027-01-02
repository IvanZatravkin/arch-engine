use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::LazyLock;

use indexmap::IndexMap;
use regex::Regex;
use tree_sitter::{Node, Tree};

use crate::rust::syntax::{attr_path, is_file_macro};
use arch_engine_types::EngineSnapshot;

use super::super::modules::Loaded;
use super::super::syntax::{
    Src, field_text, has_inner_cfg_test, has_named_child, items_of, named_children, plain,
};
use super::sites::{ModNode, RawUse};
use super::trees::{expand_use_tree, format_use_path};

const DECL_NODES: &[&str] = &[
    "struct_item",
    "enum_item",
    "union_item",
    "type_item",
    "trait_item",
    "function_item",
    "const_item",
    "static_item",
    "macro_definition",
];

/// What a module-level macro may declare.
fn visit_item_macro(src: Src<'_>, node: Node<'_>, target: &mut ModNode) -> bool {
    static MOD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?-u:\b)(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)")
            .expect("static regex")
    });
    let invocation = match node.kind() {
        "macro_invocation" => Some(node),
        "expression_statement" => named_children(node)
            .first()
            .copied()
            .filter(|child| child.kind() == "macro_invocation"),
        _ => None,
    };
    let Some(invocation) = invocation else {
        return false;
    };
    let ident = field_text(src, invocation, "macro").unwrap_or_default();
    let ident = ident.rsplit("::").next().unwrap_or_default();
    if !is_file_macro(ident) && ident != "compile_error" {
        let tokens = named_children(invocation)
            .into_iter()
            .find(|child| child.kind() == "token_tree")
            .map_or("", |tree| src.text(tree));
        let line = invocation.start_position().row + 1;
        target.mark_item_macro();
        for found in MOD.captures_iter(tokens) {
            let reason = format!("macro-module at {}:{line}", target.file());
            target.add_unmodelled_child(found[1].to_string(), reason);
        }
    }
    true
}

struct Collector<'a> {
    src: Src<'a>,
    nodes: IndexMap<String, ModNode>,
}

impl Collector<'_> {
    /// Declarations and `use`s of one block; module-level items also extend the module tree.
    fn block(
        &mut self,
        block: Node<'_>,
        current: usize,
        module_scope: bool,
        scope: &str,
        cfg_test: bool,
    ) {
        let src = self.src;
        let block_cfg_test = cfg_test || has_inner_cfg_test(src, block);
        for item in items_of(src, block) {
            let in_test = block_cfg_test || item.cfg_test();
            let child = item.node;
            if module_scope {
                self.module_item(child, current, in_test);
            }
            if child.kind() == "mod_item" {
                continue;
            }
            let name = field_text(src, child, "name").filter(|name| !name.is_empty());
            let node = &mut self.nodes[current];
            if child.kind() == "macro_definition"
                && item
                    .attributes
                    .iter()
                    .any(|text| attr_path(text) == "macro_export")
                && let Some(name) = name
            {
                node.add_exported_macro(name.to_string());
            }
            if module_scope
                && DECL_NODES.contains(&child.kind())
                && let Some(name) = name
            {
                let is_type = matches!(
                    child.kind(),
                    "struct_item" | "enum_item" | "union_item" | "type_item" | "trait_item"
                );
                node.add_local_decl(name.to_string(), is_type);
                if child.kind() == "enum_item" {
                    let variants = child
                        .child_by_field_name("body")
                        .map(named_children)
                        .unwrap_or_default()
                        .into_iter()
                        .filter(|variant| variant.kind() == "enum_variant")
                        .filter_map(|variant| field_text(src, variant, "name"))
                        .map(str::to_string)
                        .collect();
                    node.set_enum_variants(name.to_string(), variants);
                }
            }
            if child.kind() == "use_declaration" {
                self.use_declaration(child, current, module_scope, scope, in_test);
                continue;
            }
            if child.kind() == "block" {
                let at = child.start_position();
                let inner = format!("{scope}:{}:{}", at.row, at.column);
                self.block(child, current, false, &inner, in_test);
            } else {
                self.block(child, current, false, scope, in_test);
            }
        }
    }

    fn use_declaration(
        &mut self,
        child: Node<'_>,
        current: usize,
        module_scope: bool,
        scope: &str,
        in_cfg_test: bool,
    ) {
        let src = self.src;
        let public = has_named_child(child, "visibility_modifier");
        let declaration = src.position(child);
        let leaves = match child.child_by_field_name("argument") {
            Some(argument) if !child.has_error() => expand_use_tree(src, argument, &[])
                .into_iter()
                .filter(|leaf| !leaf.segments.is_empty())
                .collect(),
            _ => Vec::new(),
        };
        let node = &mut self.nodes[current];
        let unparsed = leaves.is_empty();
        let base = |span, segments: Vec<String>, raw_path: String, specifier: String| RawUse {
            alias: None,
            span,
            declaration,
            in_cfg_test,
            is_wildcard: false,
            module_scope,
            public,
            scope: scope.to_string(),
            raw_path,
            segments,
            specifier,
            unparsed,
        };
        if unparsed {
            let text = src.text(child).to_string();
            node.push_use(base(src.span(child), Vec::new(), text.clone(), text), false);
            return;
        }
        for leaf in leaves {
            let is_glob_reexport = public && leaf.is_wildcard;
            let raw_path = format_use_path(&leaf.segments);
            let specifier = match leaf.segments.split_last() {
                Some((last, rest)) if leaf.is_wildcard && last == "*" => format_use_path(rest),
                _ => raw_path.clone(),
            };
            let mut raw = base(src.span(leaf.span_node), leaf.segments, raw_path, specifier);
            raw.alias = leaf.alias;
            raw.is_wildcard = leaf.is_wildcard;
            node.push_use(raw, is_glob_reexport);
        }
    }

    fn module_item(&mut self, child: Node<'_>, current: usize, cfg_test: bool) {
        let src = self.src;
        if visit_item_macro(src, child, &mut self.nodes[current]) {
            return;
        }
        if child.kind() != "mod_item" {
            return;
        }
        let name = field_text(src, child, "name").filter(|name| !name.is_empty());
        let (Some(name), Some(body)) = (name, child.child_by_field_name("body")) else {
            return;
        };
        let id = format!(
            "{}::{name}",
            self.nodes.get_index(current).map_or("", |(id, _)| id)
        );
        let mut inline = self.nodes[current].new_inline(current, id.clone());
        if let Some(earlier) = self.nodes.get(&id) {
            inline.set_other_form(earlier);
        }
        let (index, _) = self.nodes.insert_full(id, inline);
        self.nodes[current].add_child(name.to_string(), index);
        self.module_block(body, index, cfg_test);
    }

    fn module_block(&mut self, block: Node<'_>, current: usize, cfg_test: bool) {
        let scope = self
            .nodes
            .get_index(current)
            .map(|(id, _)| id.clone())
            .unwrap_or_default();
        self.block(block, current, true, &scope, cfg_test);
    }
}

/// The segments of a written path; empty for anything else.
pub(in crate::graph::rust) fn path_segments(src: Src<'_>, node: Node<'_>) -> Vec<String> {
    match node.kind() {
        "generic_function" | "generic_type" | "generic_type_with_turbofish" => named_children(node)
            .first()
            .map_or_else(Vec::new, |first| path_segments(src, *first)),
        "identifier" | "type_identifier" | "primitive_type" | "crate" | "self" | "super" => {
            vec![src.text(node).to_string()]
        }
        "scoped_identifier" | "scoped_type_identifier" => {
            let Some(name) = node.child_by_field_name("name") else {
                return Vec::new();
            };
            let Some(path) = node.child_by_field_name("path") else {
                let mut segments = Vec::new();
                if node.child(0).is_some_and(|child| child.kind() == "::") {
                    segments.push("::".to_string());
                }
                segments.push(src.text(name).to_string());
                return segments;
            };
            let mut segments = path_segments(src, path);
            if !segments.is_empty() {
                segments.extend(path_segments(src, name));
            }
            segments
        }
        _ => Vec::new(),
    }
}

pub(super) fn build_nodes(
    snapshot: &EngineSnapshot,
    trees: &BTreeMap<String, Tree>,
    loaded: &Loaded,
) -> IndexMap<String, ModNode> {
    let modules = &loaded.modules;
    // Position of each module in path order, which is its node index.
    let mut node_of = vec![0; modules.len()];
    for (position, &index) in loaded.order.iter().enumerate() {
        node_of[index] = position;
    }
    let root_node: HashMap<&str, usize> = modules
        .iter()
        .enumerate()
        .filter(|(_, module)| module.root == module.file)
        .map(|(index, module)| (module.file.as_str(), node_of[index]))
        .collect();
    let mut nodes = IndexMap::new();
    for &index in &loaded.order {
        let module = &modules[index];
        let id = format!("{}\0{}", module.root, module.file);
        nodes.insert(
            id.clone(),
            ModNode::new_root(
                module.file.clone(),
                id,
                module.all_reachable_via_cfg_test,
                module.crate_manifest.clone(),
                root_node[module.root.as_str()],
                module.unmodelled_children.clone(),
            ),
        );
    }
    let inline_children: HashSet<usize> = modules
        .iter()
        .flat_map(|module| module.inline_children.iter().map(|inline| inline.child))
        .collect();
    let mut collector = Collector {
        src: Src { file: "", text: "" },
        nodes,
    };
    for &index in &loaded.order {
        let module = &modules[index];
        let current = node_of[index];
        if let Some(parent) = module.parent
            && !inline_children.contains(&index)
        {
            collector.nodes[current].set_parent(node_of[parent]);
        }
        for (name, &child) in &module.children {
            collector.nodes[current].add_child(plain(name).to_string(), node_of[child]);
        }
        collector.src = Src {
            file: &module.file,
            text: &snapshot.files[&module.file],
        };
        collector.module_block(trees[&module.file].root_node(), current, false);
        for inline in &module.inline_children {
            let child = node_of[inline.child];
            let owner = inline.inline.iter().try_fold(current, |owner, segment| {
                collector.nodes[owner].child(plain(segment))
            });
            if let Some(owner) = owner {
                collector.nodes[owner].add_child(plain(&inline.name).to_string(), child);
                collector.nodes[child].set_parent(owner);
            }
        }
    }
    collector.nodes
}
