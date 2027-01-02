//! The types a method is looked for on, and every function an open call could reach.

use super::super::uses::Names;
use super::index::{Function, Index, Of};
use super::std_names;
use super::ty::{FunctionId, Generics, ModuleId, Ty, TypeId, outside, substitute};

/// Bound on `Deref` targets: broken or cyclic declarations must end.
const DEPTH: usize = 8;

/// The types `value.name()` tries, in order.
#[derive(Default)]
pub(super) struct Chain {
    pub steps: Vec<Ty>,
    /// The last step leads nowhere else.
    pub closed: bool,
    /// It ends at a type from outside that may lead to what it holds.
    pub wrapper: bool,
}

/// Follows `Deref` from the receiver's type, as far as it is written.
pub(super) fn chain(index: &Index<'_>, receiver: &Ty) -> Chain {
    let mut chain = Chain::default();
    let mut ty = receiver.clone();
    for _ in 0..DEPTH {
        let next = match &ty {
            // an unknown method on a raw pointer may be a trait of the repository
            Ty::Unknown | Ty::Raw(_) => return chain,
            Ty::Own(id, arguments) => index
                .types
                .get(*id)
                .and_then(|def| def.target.as_ref())
                .map(|target| substitute(target, &type_generics(index, *id, arguments))),
            Ty::Outside(outer, arguments) if std_names::is_pointer(outer) => {
                Some(arguments.first().cloned().unwrap_or_default())
            }
            Ty::Outside(outer, arguments) => {
                chain.wrapper = may_hold_ours(outer, arguments);
                std_names::derefs_to(outer).map(|to| outside(to, arguments.clone()))
            }
            Ty::Bound { complete, .. } => {
                chain.closed = *complete;
                chain.steps.push(ty);
                return chain;
            }
            Ty::Tuple(_) | Ty::Function(..) => None,
        };
        chain.steps.push(ty);
        let Some(next) = next else {
            chain.closed = !chain.wrapper;
            return chain;
        };
        ty = next;
    }
    chain
}

/// A wrapper the table does not know may deref to what it holds.
fn may_hold_ours(outer: &str, arguments: &[Ty]) -> bool {
    !std_names::keeps_to_itself(outer)
        && arguments.iter().any(|argument| {
            matches!(
                argument.behind_pointers(),
                Ty::Own(..) | Ty::Bound { .. } | Ty::Unknown
            )
        })
}

/// What the parameters of an own type stand for in one use of it.
pub(super) fn type_generics(index: &Index<'_>, id: TypeId, arguments: &[Ty]) -> Generics {
    index.types.get(id).map_or_else(Generics::new, |def| {
        def.generics
            .iter()
            .cloned()
            .zip(arguments.iter().cloned())
            .collect()
    })
}

/// How the call was written, with the number of its arguments where the text says it.
#[derive(Clone, Copy)]
pub(super) enum Form {
    Method(Option<usize>),
    Bare(Option<usize>),
    /// `T::f(a, x)`: a receiver counts as an argument.
    Path(Option<usize>),
    /// A name without a call around it: any way of calling it.
    Any,
}

/// Every function an open call could reach: name, number of arguments where the text says it,
/// crate reachable from `from`.
pub(super) fn candidates(
    index: &Index<'_>,
    names: &Names<'_>,
    from: ModuleId,
    name: &str,
    form: Form,
) -> Vec<FunctionId> {
    let mut found: Vec<FunctionId> = names
        .written_as(name)
        .into_iter()
        .filter_map(|name| index.by_name.get(name))
        .flatten()
        .copied()
        .filter(|&id| {
            index.functions.get(id).is_some_and(|function| {
                fits(function, form) && names.reaches(from, function.place.module)
            })
        })
        .collect();
    found.sort_unstable();
    found.dedup();
    found
}

fn fits(function: &Function<'_>, form: Form) -> bool {
    let written = match form {
        Form::Method(_) => function.has_self(),
        Form::Bare(_) => function.of == Of::Nothing,
        Form::Path(_) | Form::Any => true,
    };
    written && arguments_fit(function, form)
}

pub(super) fn arguments_fit(function: &Function<'_>, form: Form) -> bool {
    let plain = function.parameters.len();
    match form {
        Form::Method(count) | Form::Bare(count) => count.is_none_or(|count| count == plain),
        Form::Path(count) => {
            count.is_none_or(|count| count == plain + usize::from(function.has_self()))
        }
        Form::Any => true,
    }
}
