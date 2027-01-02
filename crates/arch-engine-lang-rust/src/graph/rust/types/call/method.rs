//! Method calls, and calls of functions the repository declares.

use tree_sitter::Node;

use super::super::body::Body;
use super::super::lookup::{self, Form};
use super::super::proof::Verdict;
use super::super::std_methods;
use super::super::std_names;
use super::super::ty::{FunctionId, Generics, Ty, TypeId, substitute, unify};
use super::super::{Open, Outcome};
use super::{Decided, open};

impl<'t> Body<'_, 't> {
    /// A call of a function of the repository: its arguments, and what it returns here.
    pub(super) fn known(
        &mut self,
        id: FunctionId,
        receiver: Option<&Ty>,
        arguments: &[Node<'t>],
    ) -> Ty {
        let index = self.index;
        let Some(function) = index.functions.get(id) else {
            self.walk_arguments(arguments);
            return Ty::Unknown;
        };
        let mut generics = Generics::new();
        let mut arguments = arguments;
        if let Some(receiver) = receiver {
            unify(&function.self_type, receiver, &mut generics);
            if function.in_trait.is_some() {
                generics.insert("Self".into(), receiver.clone());
            }
        } else if function.has_self()
            && let Some((&first, rest)) = arguments.split_first()
        {
            let receiver = self.expr(first);
            unify(&function.self_type, &receiver, &mut generics);
            if function.in_trait.is_some() {
                generics.insert("Self".into(), receiver);
            }
            arguments = rest;
        }
        for (at, &argument) in arguments.iter().enumerate() {
            let parameter = function.parameters.get(at);
            let expected = match parameter {
                Some(Ty::Function(parameters, _)) => parameters
                    .iter()
                    .map(|parameter| substitute(parameter, &generics))
                    .collect(),
                _ => Vec::new(),
            };
            let actual = self.argument(argument, &expected);
            if let Some(parameter) = parameter {
                unify(parameter, &actual, &mut generics);
            }
        }
        substitute(&function.result, &generics)
    }

    /// What a verdict makes of a call that stays in the repository.
    pub(super) fn settled(
        &mut self,
        found: &Verdict,
        receiver: Option<&Ty>,
        arguments: &[Node<'t>],
    ) -> Option<(Outcome, Ty)> {
        match found {
            Verdict::One(id, callee) => {
                let ty = self.known(*id, receiver, arguments);
                Some((Outcome::Settled(callee.clone()), ty))
            }
            Verdict::ThroughTrait(id, callee) => {
                let ty = self.known(*id, receiver, arguments);
                Some((Outcome::ThroughTrait(callee.clone()), ty))
            }
            Verdict::Several(all) => {
                let first = *all.first()?;
                self.known(first, receiver, arguments);
                Some((open(Open::Ambiguous, self.callees(all)), Ty::Unknown))
            }
            Verdict::Open(_) | Verdict::Outside(_) => None,
        }
    }

    pub(super) fn method_call(&mut self, field: Node<'t>, arguments: &[Node<'t>]) -> Decided {
        let value = field.child_by_field_name("value");
        let receiver = value.map_or(Ty::Unknown, |value| self.expr(value));
        let Some(method) = field
            .child_by_field_name("field")
            .filter(|method| method.kind() == "field_identifier")
        else {
            // `pair.0(x)` calls a value held in a field
            self.walk_arguments(arguments);
            return Decided {
                outcome: open(Open::Unresolved, Vec::new()),
                name: None,
                detail: None,
                ty: Ty::Unknown,
            };
        };
        let name = self.place.src.text(method);
        let form = Form::Method(Some(arguments.len()));
        let chain = lookup::chain(self.index, &receiver);
        let found = self.asked(name, form).method(&chain);
        if let Verdict::Outside(proven) = found {
            let on = outside_owner(chain.steps, name);
            let ty = self.outside_method(on, name, arguments);
            return Decided::new(Outcome::External(proven), name, ty);
        }
        let on = self.receiver_of(&found, chain.steps);
        if let Some((outcome, ty)) = self.settled(&found, Some(&on), arguments) {
            return Decided::new(outcome, name, ty);
        }
        self.walk_arguments(arguments);
        let candidates = self.possible(&found, name, form);
        Decided::new(open(Open::Dispatch, candidates), name, Ty::Unknown)
    }

    /// The arguments and the result of a method the repository does not declare.
    fn outside_method(&mut self, on: Ty, method: &str, arguments: &[Node<'t>]) -> Ty {
        let own_target = |id: TypeId| {
            self.index
                .types
                .get(id)
                .is_some_and(|def| def.target.is_some())
        };
        if let Ty::Own(..) | Ty::Bound { .. } = on {
            // what `as_ref` or `borrow` hands out is the trait's to say; `clone` of a type
            // without it copies the reference, or what the type leads to
            let copies = method == "clone" && !matches!(on, Ty::Own(id, _) if own_target(id));
            self.walk_arguments(arguments);
            return if copies { on } else { Ty::Unknown };
        }
        let mut expected = std_methods::closure_parameters(&on, method);
        let mut types = Vec::new();
        for &argument in arguments {
            // the accumulator of a fold starts as its first argument
            if method == "fold"
                && let (Some(start), Some(accumulator)) = (types.first(), expected.first_mut())
                && *accumulator == Ty::Unknown
            {
                *accumulator = Ty::clone(start);
            }
            types.push(self.argument(argument, &expected));
        }
        match std_methods::result(&on, method, &types) {
            Ty::Unknown if method == "clone" => on,
            result => result,
        }
    }
    /// The type of `self` where the found function is declared for one of the types tried.
    fn receiver_of(&self, found: &Verdict, steps: Vec<Ty>) -> Ty {
        let (Verdict::One(id, _) | Verdict::ThroughTrait(id, _)) = found else {
            return Ty::Unknown;
        };
        let declared = self
            .index
            .functions
            .get(*id)
            .map(|function| &function.self_type);
        let own = |step: &Ty| match (declared, step) {
            (Some(Ty::Own(a, _)), Ty::Own(b, _)) => a == b,
            _ => false,
        };
        let at = steps.iter().position(own);
        // a trait's method: the last type tried is the one behind the pointers
        let mut steps = steps;
        at.map(|at| steps.swap_remove(at))
            .or_else(|| steps.pop())
            .unwrap_or_default()
    }
}

/// The type of the table whose method it is: a pointer's own, or what the pointers lead to.
fn outside_owner(steps: Vec<Ty>, name: &str) -> Ty {
    let pointer = |ty: &Ty| matches!(ty, Ty::Outside(outer, _) if std_names::is_pointer(outer));
    let passed =
        |ty: &Ty| (pointer(ty) && !std_methods::has(ty, name)) || matches!(ty, Ty::Own(..));
    let last = steps.last().cloned().unwrap_or_default();
    steps.into_iter().find(|ty| !passed(ty)).unwrap_or(last)
}
