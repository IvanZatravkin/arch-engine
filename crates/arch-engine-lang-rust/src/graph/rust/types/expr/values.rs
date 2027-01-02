//! Values: names, fields, indexing, arrays and struct literals.

use tree_sitter::Node;

use super::super::super::architecture::callee_name;
use super::super::super::syntax::named_parts;
use super::super::body::Body;
use super::super::index::{Def, Space};
use super::super::lookup::{self, Form, type_generics};
use super::super::proof::Verdict;
use super::super::signatures::Path;
use super::super::ty::{Generics, TraitId, Ty, TypeId, outside, substitute};
use super::super::{Open, Outcome};
use super::join;

impl<'t> Body<'_, 't> {
    /// A name standing for a value. A function named here is handed on, and recorded.
    pub(super) fn name(&mut self, node: Node<'t>) -> Ty {
        let text = self.place.src.text(node);
        if node.kind() == "identifier" {
            if let Some(ty) = self.variable(text) {
                return ty.clone();
            }
            if text == "None" {
                return outside("Option", vec![Ty::Unknown]);
            }
        }
        match self.reader().path(node, Space::Value) {
            Path::Item(Def::Function(id)) => self.handed_on(node, vec![id]),
            Path::Item(Def::Constant(at)) => self
                .index
                .constants
                .get(at)
                .map_or(Ty::Unknown, |constant| constant.ty.clone()),
            Path::Item(Def::Type(id)) | Path::Variant(id, _) => self.filled(id, &Generics::new()),
            Path::Several(defs) => {
                let functions = defs
                    .into_iter()
                    .filter_map(|def| match def {
                        Def::Function(id) => Some(id),
                        _ => None,
                    })
                    .collect::<Vec<_>>();
                if !functions.is_empty() {
                    self.handed_on(node, functions);
                }
                Ty::Unknown
            }
            Path::Associated { on, through, name } => {
                self.associated_value(node, on, through, &name)
            }
            Path::Unknown(_) if node.kind() == "scoped_identifier" => {
                let last = node
                    .child_by_field_name("name")
                    .map_or("", |name| self.place.src.text(name));
                let reachable =
                    lookup::candidates(self.index, self.names, self.place.module, last, Form::Any);
                if !reachable.is_empty() {
                    self.handed_on(node, reachable);
                }
                Ty::Unknown
            }
            _ => Ty::Unknown,
        }
    }

    /// `Type::CONST`, `Self::Variant`, `Type::function`.
    fn associated_value(
        &mut self,
        node: Node<'t>,
        on: Ty,
        through: Option<TraitId>,
        name: &str,
    ) -> Ty {
        if let Ty::Own(id, _) = &on
            && let Some(def) = self.index.types.get(*id)
        {
            if def.variants.contains_key(name) {
                return on;
            }
            if let Some(constant) = def.constants.get(name) {
                return constant.clone();
            }
        }
        let functions = match self.associated(&on, through, name, Form::Any) {
            Verdict::One(id, _) | Verdict::ThroughTrait(id, _) => vec![id],
            Verdict::Outside(_) => return Ty::Unknown,
            // an associated constant is written in capitals and calls nothing
            Verdict::Open(all) if all.is_empty() => {
                if name.starts_with(char::is_uppercase) {
                    return Ty::Unknown;
                }
                lookup::candidates(self.index, self.names, self.place.module, name, Form::Any)
            }
            Verdict::Open(all) | Verdict::Several(all) => all,
        };
        if functions.is_empty() {
            return Ty::Unknown;
        }
        self.handed_on(node, functions)
    }

    fn handed_on(&mut self, node: Node<'t>, functions: Vec<usize>) -> Ty {
        let ty = match functions.as_slice() {
            [only] => self.index.functions.get(*only).map_or(Ty::Unknown, |f| {
                Ty::Function(f.parameters.clone(), Box::new(f.result.clone()))
            }),
            _ => Ty::Unknown,
        };
        if self.done.insert(node.id()) {
            let text = callee_name(self.place.src, node);
            let name = text.rsplit(['.', ':']).next().map(str::to_string);
            let outcome = Outcome::Open {
                reason: Open::Value,
                candidates: self.callees(&functions),
            };
            self.record(node, text, name, None, outcome);
        }
        ty
    }

    pub(super) fn field(&mut self, node: Node<'t>) -> Ty {
        let mut ty = self.field_expr(node, "value");
        let Some(field) = node.child_by_field_name("field") else {
            return Ty::Unknown;
        };
        let name = self.place.src.text(field);
        // bounded: `Deref` targets of broken code may go in a circle
        for _ in 0..8 {
            ty = match ty.behind_pointers() {
                Ty::Tuple(items) => {
                    let item = name.parse::<usize>().ok().and_then(|at| items.get(at));
                    return item.cloned().unwrap_or_default();
                }
                Ty::Own(id, arguments) => {
                    let Some(def) = self.index.types.get(*id) else {
                        return Ty::Unknown;
                    };
                    let generics = type_generics(self.index, *id, arguments);
                    if let Some(written) = def.fields.0.get(name) {
                        return substitute(written, &generics);
                    }
                    match &def.target {
                        Some(target) => substitute(target, &generics),
                        None => return Ty::Unknown,
                    }
                }
                _ => return Ty::Unknown,
            };
        }
        Ty::Unknown
    }

    pub(super) fn indexed(&mut self, node: Node<'t>) -> Ty {
        let parts = named_parts(node);
        let mut types = Vec::new();
        for &part in &parts {
            types.push(self.expr(part));
        }
        let base = types.first().cloned().unwrap_or_default();
        if parts
            .get(1)
            .is_some_and(|index| index.kind() == "range_expression")
        {
            return base;
        }
        match base.behind_pointers() {
            Ty::Outside(name, arguments) => match &**name {
                "Vec" | "VecDeque" | "array" | "slice" => {
                    arguments.first().cloned().unwrap_or_default()
                }
                "HashMap" | "BTreeMap" | "IndexMap" => {
                    arguments.get(1).cloned().unwrap_or_default()
                }
                _ => Ty::Unknown,
            },
            _ => Ty::Unknown,
        }
    }

    pub(super) fn array(&mut self, node: Node<'t>) -> Ty {
        let length = node.child_by_field_name("length");
        let mut item = Ty::Unknown;
        for child in named_parts(node) {
            if child.kind() == "attribute_item" {
                continue;
            }
            let ty = self.expr(child);
            if length.is_none_or(|length| length.id() != child.id()) {
                item = join(item, ty);
            }
        }
        // a readable `vec![..]` is an array whose macro name is blanked
        let before = self.original.text.get(..node.start_byte()).unwrap_or("");
        let name = if before.trim_end().ends_with("vec!") {
            "Vec"
        } else {
            "array"
        };
        outside(name, vec![item])
    }

    pub(super) fn structure(&mut self, node: Node<'t>) -> Ty {
        let head = node.child_by_field_name("name");
        let made = head.and_then(|head| self.constructed(head));
        let body = node.child_by_field_name("body");
        for entry in body.map(named_parts).unwrap_or_default() {
            match entry.kind() {
                "field_initializer" => {
                    self.field_expr(entry, "value");
                }
                _ => self.each_child(entry),
            }
        }
        match made {
            Some((id, _)) => self.filled(id, &Generics::new()),
            None => match head.map(|head| self.reader().ty(head)) {
                Some(ty @ Ty::Outside(..)) => ty,
                _ => Ty::Unknown,
            },
        }
    }

    /// An own type with the parameters its values have shown.
    pub(in super::super) fn filled(&self, id: TypeId, generics: &Generics) -> Ty {
        let arguments = self.index.types.get(id).map_or_else(Vec::new, |def| {
            def.generics
                .iter()
                .map(|name| generics.get(name).cloned().unwrap_or_default())
                .collect()
        });
        Ty::Own(id, arguments)
    }
}
