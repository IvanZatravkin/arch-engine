//! Structs, traits, implementations and functions of the repository, per module and block.

mod declared;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use tree_sitter::Node;

use super::super::syntax::{Src, field_text, named_children};
use super::super::uses::Names;
use super::std_names::Takes;
use super::ty::{FunctionId, ModuleId, TraitId, Ty, TypeId};
use super::{Callee, Override, Source};

/// Where an item is written: what reading a type or a path there needs.
#[derive(Clone)]
pub(super) struct Place<'t> {
    /// Text of the readable file where there is one.
    pub src: Src<'t>,
    pub module: ModuleId,
    /// The block chain `uses::scope_chain` walks.
    pub scope: Arc<str>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum Def {
    Type(TypeId),
    Trait(TraitId),
    Alias(usize),
    Constant(usize),
    Function(FunctionId),
    /// Position in `Index::macros`.
    Macro(usize),
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Space {
    Type,
    Value,
    Macro,
}

pub(super) struct Function<'t> {
    pub place: Place<'t>,
    pub node: Node<'t>,
    pub callee: Callee,
    /// The `impl` or `trait` item around it.
    pub owner: Option<Node<'t>>,
    /// The trait that declares it.
    pub in_trait: Option<TraitId>,
    /// What kind of block it belongs to; `signatures::fill` reads it.
    pub of: Of,
    pub takes: Takes,
    /// Its `impl` is for every value of the type: no bounds and no given arguments.
    pub plain: bool,
    /// Without `self`.
    pub parameters: Vec<Ty>,
    pub result: Ty,
    /// What `Self` means here.
    pub self_type: Ty,
}

/// What a function belongs to.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Of {
    Nothing,
    Inherent,
    /// A trait of the repository: its declaration or an implementation.
    Trait(TraitId),
    /// A trait from outside, or one that is not known.
    Elsewhere,
}

impl Function<'_> {
    pub(super) fn has_self(&self) -> bool {
        self.takes != Takes::Nothing
    }

    pub(super) fn has_body(&self) -> bool {
        self.node.child_by_field_name("body").is_some()
    }
}

#[derive(Default)]
pub(super) struct Fields(pub HashMap<String, Ty>);

pub(super) struct TypeDef<'t> {
    pub place: Place<'t>,
    pub node: Node<'t>,
    pub callee: Callee,
    pub generics: Vec<Arc<str>>,
    /// Positions name the fields of a tuple struct.
    pub fields: Fields,
    pub variants: HashMap<String, Fields>,
    /// `Deref::Target` of its implementation.
    pub target: Option<Ty>,
    pub constants: HashMap<String, Ty>,
}

/// One `impl` block of a trait of the repository.
pub(super) struct Block {
    pub node: usize,
    pub ty: Ty,
    pub plain: bool,
}

pub(super) struct TraitDef<'t> {
    pub node: Node<'t>,
    pub name: &'t str,
    pub blocks: Vec<Block>,
    pub methods: HashMap<String, FunctionId>,
    /// It has supertraits, which are not read.
    pub open: bool,
}

pub(super) struct Written<'t> {
    pub place: Place<'t>,
    pub node: Node<'t>,
    pub ty: Ty,
}

#[derive(Default)]
pub(super) struct Index<'t> {
    pub functions: Vec<Function<'t>>,
    pub types: Vec<TypeDef<'t>>,
    pub traits: Vec<TraitDef<'t>>,
    pub aliases: Vec<Written<'t>>,
    pub constants: Vec<Written<'t>>,
    pub macros: Vec<Callee>,
    pub impls: Vec<Written<'t>>,
    /// Every function and method: the candidates of an open call.
    pub by_name: HashMap<String, Vec<FunctionId>>,
    pub overrides: Vec<Override>,
    /// Every name in macros that could not be read.
    pub unread: HashSet<&'t str>,
    /// Those, and every name in derives and `macro_rules!`: an `impl` of such a trait may be
    /// written where no one reads it.
    pub written: HashSet<&'t str>,
    /// The words in the body of each `macro_rules!`, by its name.
    pub words: HashMap<&'t str, HashSet<&'t str>>,
    /// Blocks that call a macro of the repository.
    calling: Vec<(ModuleId, Arc<str>, &'t str)>,
    /// What each module declares under a name, with the block it is written in.
    declarations: HashMap<(ModuleId, String), Vec<Declared>>,
}

/// The block a declaration is written in, and what it declares.
type Declared = (Arc<str>, Def);

/// The `trait` or `impl` item a function or constant is written in.
#[derive(Clone, Copy)]
struct Owner<'t> {
    node: Node<'t>,
    of_trait: Option<TraitId>,
}

impl<'t> Index<'t> {
    /// Items and names; `signatures::fill` adds the types.
    pub(super) fn build(names: &Names<'_>, sources: &BTreeMap<&str, Source<'t>>) -> Self {
        let mut index = Index {
            unread: sources
                .values()
                .flat_map(|source| &source.unread.names)
                .map(|unread| unread.name.as_str())
                .collect(),
            ..Index::default()
        };
        for (module, file) in names.files() {
            let Some(source) = sources.get(file) else {
                continue;
            };
            let (text, tree) = match source.readable {
                Some(readable) => (readable.text.as_str(), &readable.tree),
                None => (source.src.text, source.tree),
            };
            let place = Place {
                src: Src {
                    file: source.src.file,
                    text,
                },
                module,
                scope: names.scope(module).into(),
            };
            index.items(names, tree.root_node(), &place, None);
        }
        index.written.extend(&index.unread);
        let own = &index.words;
        index
            .calling
            .retain(|(_, _, name)| own.get(name).is_some_and(|words| words.contains("use")));
        index
    }

    fn items(
        &mut self,
        names: &Names<'_>,
        parent: Node<'t>,
        place: &Place<'t>,
        owner: Option<Owner<'t>>,
    ) {
        for node in named_children(parent) {
            match node.kind() {
                "attribute_item" => self.may_write(place.src.text(node)),
                "inner_attribute_item"
                | "line_comment"
                | "block_comment"
                | "token_tree"
                | "use_declaration" => {}
                "mod_item" => self.module(names, node, place),
                "struct_item" | "enum_item" | "union_item" => self.type_definition(node, place),
                "trait_item" => self.trait_definition(names, node, place),
                "impl_item" => self.implementation(names, node, place),
                "function_item" | "function_signature_item" => {
                    self.function(names, node, place, owner);
                }
                "const_item" | "static_item" => {
                    self.constant(node, place, owner);
                    self.items(names, node, place, None);
                }
                "type_item" if owner.is_none() => self.alias(node, place),
                "macro_invocation" => {
                    if let Some(path) = node.child_by_field_name("macro") {
                        let name = place.src.text(path).rsplit("::").next().unwrap_or_default();
                        self.calling.push((place.module, place.scope.clone(), name));
                    }
                }
                "macro_definition" => self.macro_definition(node, place),
                "block" => {
                    let inner = block_place(place, node);
                    self.items(names, node, &inner, None);
                }
                _ => self.items(names, node, place, owner),
            }
        }
    }

    /// An inline `mod` of a module is a module of its own; one inside a block is read as a block.
    fn module(&mut self, names: &Names<'_>, node: Node<'t>, place: &Place<'t>) {
        let Some(body) = node.child_by_field_name("body") else {
            return;
        };
        let child = field_text(place.src, node, "name")
            .filter(|_| *place.scope == *names.scope(place.module))
            .and_then(|name| names.child(place.module, name));
        let inner = match child {
            Some(module) => Place {
                src: place.src,
                module,
                scope: names.scope(module).into(),
            },
            None => block_place(place, body),
        };
        self.items(names, body, &inner, None);
    }

    fn type_definition(&mut self, node: Node<'t>, place: &Place<'t>) {
        let Some((name, callee)) = callee(place, node) else {
            return;
        };
        self.declare(place, name, Def::Type(self.types.len()));
        self.lengths(node, place);
        self.types.push(TypeDef {
            place: place.clone(),
            node,
            callee,
            generics: Vec::new(),
            fields: Fields::default(),
            variants: HashMap::new(),
            target: None,
            constants: HashMap::new(),
        });
    }

    fn trait_definition(&mut self, names: &Names<'_>, node: Node<'t>, place: &Place<'t>) {
        let Some(name) = field_text(place.src, node, "name") else {
            return;
        };
        let id = self.traits.len();
        self.declare(place, name, Def::Trait(id));
        self.traits.push(TraitDef {
            node,
            name,
            blocks: Vec::new(),
            methods: HashMap::new(),
            open: false,
        });
        if let Some(body) = node.child_by_field_name("body") {
            let owner = Owner {
                node,
                of_trait: Some(id),
            };
            self.items(names, body, place, Some(owner));
        }
    }

    fn implementation(&mut self, names: &Names<'_>, node: Node<'t>, place: &Place<'t>) {
        self.impls.push(Written {
            place: place.clone(),
            node,
            ty: Ty::Unknown,
        });
        if let Some(body) = node.child_by_field_name("body") {
            let owner = Owner {
                node,
                of_trait: None,
            };
            self.items(names, body, place, Some(owner));
        }
    }

    fn function(
        &mut self,
        names: &Names<'_>,
        node: Node<'t>,
        place: &Place<'t>,
        owner: Option<Owner<'t>>,
    ) {
        if let Some((name, callee)) = callee(place, node) {
            let id = self.functions.len();
            match owner.and_then(|owner| owner.of_trait) {
                Some(of) => {
                    self.traits[of].methods.insert(name.to_string(), id);
                }
                None if owner.is_none() => self.declare(place, name, Def::Function(id)),
                None => {}
            }
            self.functions.push(Function {
                place: place.clone(),
                node,
                callee,
                owner: owner.map(|owner| owner.node),
                in_trait: owner.and_then(|owner| owner.of_trait),
                of: Of::Nothing,
                takes: takes_self(place.src, node),
                plain: true,
                parameters: Vec::new(),
                result: Ty::Unknown,
                self_type: Ty::Unknown,
            });
        }
        // Items written inside the body; its `block` opens their scope.
        self.items(names, node, place, None);
    }

    /// Constants of `impl` and `trait` are walked like the others but not found by their name.
    fn constant(&mut self, node: Node<'t>, place: &Place<'t>, owner: Option<Owner<'t>>) {
        if owner.is_none()
            && let Some(name) = field_text(place.src, node, "name")
        {
            self.declare(place, name, Def::Constant(self.constants.len()));
        }
        self.constants.push(Written {
            place: place.clone(),
            node,
            ty: Ty::Unknown,
        });
    }

    /// The length of an array in a type is an expression of its own.
    fn lengths(&mut self, node: Node<'t>, place: &Place<'t>) {
        for child in named_children(node) {
            self.lengths(child, place);
        }
        if let Some(node) = node.child_by_field_name("length") {
            self.constants.push(Written {
                place: place.clone(),
                node,
                ty: Ty::Unknown,
            });
        }
    }

    /// Whether a macro called in this block may bring in names, so that one that the block does
    /// not declare has no certain meaning.
    pub(super) fn may_import(&self, module: ModuleId, block: &str) -> bool {
        self.calling
            .iter()
            .any(|(at, scope, _)| *at == module && **scope == *block)
    }

    fn alias(&mut self, node: Node<'t>, place: &Place<'t>) {
        self.lengths(node, place);
        if let Some(name) = field_text(place.src, node, "name") {
            self.declare(place, name, Def::Alias(self.aliases.len()));
            self.aliases.push(Written {
                place: place.clone(),
                node,
                ty: Ty::Unknown,
            });
        }
    }

    fn may_write(&mut self, text: &'t str) {
        self.written.extend(words(text));
    }

    fn macro_definition(&mut self, node: Node<'t>, place: &Place<'t>) {
        if let Some((name, callee)) = callee(place, node) {
            self.declare(place, name, Def::Macro(self.macros.len()));
            self.macros.push(callee);
            let text = place.src.text(node);
            self.may_write(text);
            self.words.entry(name).or_default().extend(words(text));
        }
    }
}

fn words(text: &str) -> impl Iterator<Item = &str> {
    let all = text.split(|c: char| !c.is_alphanumeric() && c != '_');
    all.filter(|word| !word.is_empty())
}

/// The chain `scope` continued by `block`, as `uses::scope_chain` reads it.
pub(super) fn inner_scope(scope: &str, block: Node<'_>) -> Arc<str> {
    let at = block.start_position();
    format!("{scope}:{}:{}", at.row, at.column).into()
}

fn block_place<'t>(place: &Place<'t>, block: Node<'t>) -> Place<'t> {
    Place {
        scope: inner_scope(&place.scope, block),
        ..*place
    }
}

/// The item's name and where its entity is found.
fn callee<'t>(place: &Place<'t>, node: Node<'t>) -> Option<(&'t str, Callee)> {
    let name = field_text(place.src, node, "name").filter(|name| !name.is_empty())?;
    let span = place.src.span(node);
    let callee = Callee {
        file: place.src.file.to_string(),
        name: name.to_string(),
        end: (span.end_line, span.end_column),
    };
    Some((name, callee))
}

fn takes_self(src: Src<'_>, function: Node<'_>) -> Takes {
    let parameters = function.child_by_field_name("parameters");
    for parameter in parameters.map(named_children).unwrap_or_default() {
        if parameter.kind() == "self_parameter" {
            let text = src.text(parameter);
            let mutable = text.split_whitespace().any(|word| word.ends_with("mut"));
            return match (text.starts_with('&'), mutable) {
                (true, true) => Takes::RefMut,
                (true, false) => Takes::Ref,
                (false, _) => Takes::Value,
            };
        }
        if field_text(src, parameter, "pattern") == Some("self") {
            return Takes::Typed;
        }
    }
    Takes::Nothing
}
