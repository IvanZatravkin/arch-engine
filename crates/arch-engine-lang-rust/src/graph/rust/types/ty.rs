//! The type value: what written types say, with `Unknown` wherever they say nothing.

use std::collections::HashMap;
use std::sync::Arc;

use super::std_names;

pub(super) type FunctionId = usize;
pub(super) type TypeId = usize;
pub(super) type TraitId = usize;
/// Position in `Names::nodes`.
pub(super) type ModuleId = usize;

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) enum Ty {
    #[default]
    Unknown,
    /// A struct, enum or union of the repository.
    Own(TypeId, Vec<Ty>),
    /// A type that certainly comes from outside, under its own last name (`VecDeque`, `str`).
    /// References are dropped; `Box`, `Rc` and `Arc` stay.
    Outside(Arc<str>, Vec<Ty>),
    Tuple(Vec<Ty>),
    /// `*const T` and `*mut T`. Only `*p` leads to the target.
    Raw(Box<Ty>),
    /// A type parameter, `impl Trait` or `dyn Trait`. The name is empty for the last two.
    Bound {
        name: Arc<str>,
        traits: Vec<TraitId>,
        /// Every bound is known, so a method none of them has comes from outside.
        complete: bool,
    },
    /// Parameters and result of a function or closure.
    Function(Vec<Ty>, Box<Ty>),
}

/// What type parameters stand for.
pub(super) type Generics = HashMap<Arc<str>, Ty>;

pub(super) fn outside(name: &str, arguments: Vec<Ty>) -> Ty {
    Ty::Outside(name.into(), arguments)
}

impl Ty {
    pub(super) fn argument(&self, at: usize) -> Ty {
        match self {
            Ty::Own(_, all) | Ty::Outside(_, all) | Ty::Tuple(all) => {
                all.get(at).cloned().unwrap_or_default()
            }
            _ => Ty::Unknown,
        }
    }

    /// The type behind `Box`, `Rc`, `Arc` and the other pointers that deref to their argument.
    pub(super) fn behind_pointers(&self) -> &Ty {
        let mut ty = self;
        while let Ty::Outside(name, arguments) = ty
            && std_names::is_pointer(name)
            && let Some(target) = arguments.first()
        {
            ty = target;
        }
        ty
    }

    fn map(&self, change: &impl Fn(&Ty) -> Ty) -> Ty {
        let all = |types: &[Ty]| types.iter().map(change).collect::<Vec<_>>();
        match self {
            Ty::Own(id, arguments) => Ty::Own(*id, all(arguments)),
            Ty::Outside(name, arguments) => Ty::Outside(name.clone(), all(arguments)),
            Ty::Tuple(items) => Ty::Tuple(all(items)),
            Ty::Raw(target) => Ty::Raw(Box::new(change(target))),
            Ty::Function(parameters, result) => {
                Ty::Function(all(parameters), Box::new(change(result)))
            }
            Ty::Unknown | Ty::Bound { .. } => self.clone(),
        }
    }
}

/// `ty` with its named parameters replaced; one without an entry becomes `Unknown`.
pub(super) fn substitute(ty: &Ty, generics: &Generics) -> Ty {
    match ty {
        Ty::Bound { name, .. } if !name.is_empty() => {
            generics.get(name).cloned().unwrap_or_default()
        }
        _ => ty.map(&|inner| substitute(inner, generics)),
    }
}

/// Learns from `actual` what the parameters in `written` stand for. The first answer stays.
pub(super) fn unify(written: &Ty, actual: &Ty, generics: &mut Generics) {
    if let Ty::Bound { name, .. } = written {
        if !name.is_empty() && *actual != Ty::Unknown {
            let known = generics.entry(name.clone()).or_default();
            if *known == Ty::Unknown {
                *known = actual.clone();
            }
        }
        return;
    }
    let pairs = |left: &[Ty], right: &[Ty], generics: &mut Generics| {
        for (left, right) in left.iter().zip(right) {
            unify(left, right, generics);
        }
    };
    match (written.behind_pointers(), actual.behind_pointers()) {
        (bound @ Ty::Bound { .. }, actual) => unify(bound, actual, generics),
        (Ty::Own(a, left), Ty::Own(b, right)) if a == b => pairs(left, right, generics),
        // `&[T]` also takes a `Vec<T>` or an array
        (Ty::Outside(a, left), Ty::Outside(b, right))
            if a == b || std_names::derefs_to(b) == Some(&**a) =>
        {
            pairs(left, right, generics);
        }
        (Ty::Tuple(left), Ty::Tuple(right)) => pairs(left, right, generics),
        (Ty::Raw(left), Ty::Raw(right)) => unify(left, right, generics),
        (Ty::Function(_, left), Ty::Function(_, right)) => unify(left, right, generics),
        _ => {}
    }
}

/// `written` with its unknown parts taken from `actual`.
pub(super) fn complete(written: &Ty, actual: &Ty) -> Ty {
    let pairs = |left: &[Ty], right: &[Ty]| {
        left.iter()
            .enumerate()
            .map(|(at, ty)| complete(ty, right.get(at).unwrap_or(&Ty::Unknown)))
            .collect::<Vec<_>>()
    };
    match (written, actual) {
        (Ty::Unknown, actual) => actual.clone(),
        (Ty::Own(a, left), Ty::Own(b, right)) if a == b => Ty::Own(*a, pairs(left, right)),
        (Ty::Outside(a, left), Ty::Outside(b, right)) if a == b => {
            Ty::Outside(a.clone(), pairs(left, right))
        }
        (Ty::Tuple(left), Ty::Tuple(right)) if left.len() == right.len() => {
            Ty::Tuple(pairs(left, right))
        }
        _ => written.clone(),
    }
}
