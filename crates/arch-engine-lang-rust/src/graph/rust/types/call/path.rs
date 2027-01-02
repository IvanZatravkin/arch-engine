//! Calls of a path: functions, constructors and associated functions.

use tree_sitter::Node;

use super::super::body::Body;
use super::super::index::{Def, Function, Space};
use super::super::lookup::Form;
use super::super::proof::{self, Verdict};
use super::super::signatures::Path;
use super::super::std_methods;
use super::super::std_names;
use super::super::ty::{Generics, TraitId, Ty, TypeId, outside, unify};
use super::super::{Open, Outcome};
use super::{Decided, open, returned};

impl<'t> Body<'_, 't> {
    pub(super) fn path_call(&mut self, callee: Node<'t>, arguments: &[Node<'t>]) -> Decided {
        let bare = callee.kind() == "identifier";
        let text = self.place.src.text(callee);
        let name = callee
            .child_by_field_name("name")
            .map_or(text, |name| self.place.src.text(name));
        if bare && let Some(ty) = self.variable(text).map(returned) {
            self.walk_arguments(arguments);
            return Decided::new(Outcome::Local, name, ty);
        }
        if bare
            && text == "Self"
            && let Some(Ty::Own(id, _)) = self.own
        {
            return self.construct(id, None, name, arguments);
        }
        let count = Some(arguments.len());
        let form = if bare {
            Form::Bare(count)
        } else {
            Form::Path(count)
        };
        match self.reader().path(callee, Space::Value) {
            Path::Item(def) => self.item_call(def, name, arguments),
            Path::Variant(id, variant) => self.construct(id, Some(&variant), name, arguments),
            Path::Several(defs) => {
                self.walk_arguments(arguments);
                let candidates = defs
                    .iter()
                    .filter_map(|def| match def {
                        Def::Function(id) => self.index.functions.get(*id).map(|f| &f.callee),
                        Def::Type(id) => self.index.types.get(*id).map(|t| &t.callee),
                        _ => None,
                    })
                    .cloned()
                    .collect();
                Decided::new(open(Open::Ambiguous, candidates), name, Ty::Unknown)
            }
            Path::Associated { on, through, name } => {
                self.associated_call(on, through, &name, arguments)
            }
            Path::Outside(_) => self.outside_call(callee, name, arguments),
            Path::Unknown(_) if bare && matches!(text, "Some" | "Ok" | "Err" | "drop") => {
                self.outside_call(callee, name, arguments)
            }
            Path::Unknown(detail) => {
                self.walk_arguments(arguments);
                let candidates = self.reachable(name, form);
                Decided {
                    detail,
                    ..Decided::new(open(Open::Unresolved, candidates), name, Ty::Unknown)
                }
            }
        }
    }

    fn item_call(&mut self, def: Def, name: &str, arguments: &[Node<'t>]) -> Decided {
        let index = self.index;
        let aliased = match def {
            Def::Alias(at) => match index.aliases.get(at).map(|alias| &alias.ty) {
                Some(Ty::Own(id, _)) => Some(*id),
                _ => None,
            },
            _ => None,
        };
        match (def, aliased) {
            (Def::Function(id), _) => {
                let ty = self.known(id, None, arguments);
                let outcome = index.functions.get(id).map_or_else(
                    || open(Open::Unresolved, Vec::new()),
                    |function| Outcome::Settled(proof::named(&function.callee)),
                );
                Decided::new(outcome, name, ty)
            }
            (Def::Type(id), _) | (_, Some(id)) => self.construct(id, None, name, arguments),
            _ => {
                self.walk_arguments(arguments);
                // a constant may hold a function; the one it holds is recorded where it is named
                let ty = match def {
                    Def::Constant(at) => index
                        .constants
                        .get(at)
                        .map_or(Ty::Unknown, |constant| returned(&constant.ty)),
                    _ => Ty::Unknown,
                };
                Decided::new(open(Open::Unresolved, Vec::new()), name, ty)
            }
        }
    }

    /// A constructor settles on the struct or the enum.
    fn construct(
        &mut self,
        id: TypeId,
        variant: Option<&str>,
        name: &str,
        arguments: &[Node<'t>],
    ) -> Decided {
        let types = self.walk_arguments(arguments);
        let mut generics = Generics::new();
        if let Some(fields) = self.fields(id, variant) {
            for (at, actual) in types.iter().enumerate() {
                if let Some(written) = fields.get(&at.to_string()) {
                    unify(written, actual, &mut generics);
                }
            }
        }
        let outcome = self.index.types.get(id).map_or_else(
            || open(Open::Unresolved, Vec::new()),
            |def| Outcome::Settled(proof::named(&def.callee)),
        );
        Decided::new(outcome, name, self.filled(id, &generics))
    }

    fn associated_call(
        &mut self,
        on: Ty,
        through: Option<TraitId>,
        name: &str,
        arguments: &[Node<'t>],
    ) -> Decided {
        if let Ty::Own(id, _) = &on
            && self
                .index
                .types
                .get(*id)
                .is_some_and(|def| def.variants.contains_key(name))
        {
            return self.construct(*id, Some(name), name, arguments);
        }
        let form = Form::Path(Some(arguments.len()));
        let found = self.associated(&on, through, name, form);
        if let Verdict::Outside(proven) = found {
            let types = self.walk_arguments(arguments);
            let ty = self.made_outside(&on, name, &types);
            return Decided::new(Outcome::External(proven), name, ty);
        }
        // with a receiver among the arguments, `known` takes the type from it
        let receiver = match &found {
            Verdict::One(id, _) | Verdict::ThroughTrait(id, _)
                if self
                    .index
                    .functions
                    .get(*id)
                    .is_some_and(Function::has_self) =>
            {
                None
            }
            _ => Some(&on),
        };
        if let Some((outcome, ty)) = self.settled(&found, receiver, arguments) {
            return Decided::new(outcome, name, ty);
        }
        self.walk_arguments(arguments);
        let candidates = self.possible(&found, name, form);
        Decided {
            detail: Some("associated function not resolved".to_string()),
            ..Decided::new(open(Open::Unresolved, candidates), name, Ty::Unknown)
        }
    }

    /// What `Type::name(..)` returns when the function is not the repository's.
    fn made_outside(&self, on: &Ty, name: &str, types: &[Ty]) -> Ty {
        let constructor = matches!(name, "new" | "default" | "with_capacity" | "from");
        match on {
            // a wrapper made from a value holds that value
            Ty::Outside(outer, held)
                if matches!(name, "new" | "pin") && std_names::is_pointer(outer) =>
            {
                let held = types.first().cloned().or_else(|| held.first().cloned());
                Ty::Outside(outer.clone(), held.into_iter().collect())
            }
            Ty::Outside(outer, _) => {
                let result = std_methods::result(on, name, types);
                if result == Ty::Unknown && constructor && std_names::keeps_to_itself(outer) {
                    on.clone()
                } else {
                    result
                }
            }
            Ty::Own(..) if matches!(name, "default" | "from") => on.clone(),
            _ => Ty::Unknown,
        }
    }

    /// A path that certainly leads outside: a free function or a type's function.
    fn outside_call(&mut self, callee: Node<'t>, name: &str, arguments: &[Node<'t>]) -> Decided {
        let types = self.walk_arguments(arguments);
        let first = || types.first().cloned().unwrap_or_default();
        let owner = callee.child_by_field_name("path").and_then(|path| {
            let path = path.child_by_field_name("type").unwrap_or(path);
            let last = path.child_by_field_name("name").unwrap_or(path);
            let last = self.place.src.text(last);
            (last.starts_with(char::is_uppercase) || last == "str")
                .then(|| outside(last, Vec::new()))
        });
        let ty = match (owner, name) {
            (Some(owner), _) => self.made_outside(&owner, name, &types),
            (None, "Some") => outside("Option", vec![first()]),
            (None, "Ok") => outside("Result", vec![first(), Ty::Unknown]),
            (None, "Err") => outside("Result", vec![Ty::Unknown, first()]),
            _ => Ty::Unknown,
        };
        Decided::new(Outcome::External(proof::named_outside()), name, ty)
    }
}
