//! The one place that calls an answer about a call certain: everything else the name could
//! mean is ruled out. Nothing else can build a `Proven`, so no caller can skip this.
//!
//! Rust tries the types a value derefs to in order. At each of them every method of that name in
//! the repository is ruled out by its type or its trait, or it may be the one. The call is
//! certain when a single one is left and nothing from outside could come before it.

use std::collections::HashSet;

use super::super::uses::Names;
use super::Callee;
use super::index::{Function, Index, Of};
use super::lookup::{Chain, Form, arguments_fit};
use super::std_names::{self, ITERATOR, Takes};
use super::ty::{FunctionId, ModuleId, TraitId, Ty};
use super::{TraitMethod, std_methods};

/// The name the table of standard methods gives every number type.
pub(super) const NUMBER: &str = "num";

/// What was proven. Only this file builds one.
#[derive(Clone, Debug, PartialEq)]
pub(in crate::graph::rust) struct Proven<T>(T);

impl<T> Proven<T> {
    pub(in crate::graph::rust) fn get(&self) -> &T {
        &self.0
    }

    pub(super) fn into_inner(self) -> T {
        self.0
    }
}

pub(super) enum Verdict {
    One(FunctionId, Proven<Callee>),
    /// The trait's declaration; any implementation may run.
    ThroughTrait(FunctionId, Proven<Callee>),
    Outside(Proven<()>),
    /// Declarations that fit the same type; which one runs is not settled.
    Several(Vec<FunctionId>),
    /// The type, or what else it may have, is not known: one of these, or something from
    /// outside. When empty, anything called that.
    Open(Vec<FunctionId>),
}

/// A path names one declaration: `uses` and `signatures::paths` ruled out the others.
pub(super) fn named(callee: &Callee) -> Proven<Callee> {
    Proven(callee.clone())
}

/// A path leads to something the repository does not declare.
pub(super) fn named_outside() -> Proven<()> {
    Proven(())
}

/// One question: what does this name mean, written like this, in this module?
pub(super) struct Asked<'a, 't> {
    pub index: &'a Index<'t>,
    pub names: &'a Names<'a>,
    pub from: ModuleId,
    pub name: &'a str,
    pub form: Form,
}

impl<'t> Asked<'_, 't> {
    /// `receiver.name()`.
    pub(super) fn method(&self, chain: &Chain) -> Verdict {
        let rivals = self.rivals();
        let applying: Vec<Vec<FunctionId>> = chain
            .steps
            .iter()
            .map(|step| self.applying(&rivals, step))
            .collect();
        let prelude = std_names::for_every_type(self.name).is_some();
        // something that is not read may have the method at a type already passed
        let mut hidden = false;
        let mut unread = false;
        for (at, (step, here)) in chain.steps.iter().zip(&applying).enumerate() {
            let outside = std_methods::has(step, self.name);
            if here.is_empty() {
                if outside {
                    return Verdict::Outside(Proven(()));
                }
                unread |= matches!(step, Ty::Own(..)) && self.index.unread.contains(self.name);
                hidden |= prelude || unread;
                continue;
            }
            let later = applying[at + 1..].iter().any(|found| !found.is_empty());
            let found = (!hidden && !outside)
                .then(|| self.winner(here, step, later))
                .flatten();
            let several = !hidden && !outside && !later && here.len() > 1;
            return found.unwrap_or_else(|| self.open(&applying[at..].concat(), several));
        }
        // a wrapper that is not known may lead to any type it holds
        if (chain.closed || (chain.wrapper && rivals.is_empty())) && !unread {
            return Verdict::Outside(Proven(()));
        }
        Verdict::Open(Vec::new())
    }

    /// `Type::name`: only what the type itself or its traits declare, no `Deref`.
    pub(super) fn associated(&self, on: &Ty) -> Verdict {
        let here = self.applying(&self.rivals(), on);
        let (certain, table) = match on {
            Ty::Unknown | Ty::Raw(_) => (false, false),
            Ty::Bound { complete, .. } => (*complete, false),
            Ty::Own(..) => (!self.index.unread.contains(self.name), false),
            // `Default::default()` may run an implementation written here
            Ty::Outside(outer, _) => (
                !self.implemented_here(outer),
                std_methods::has(on, self.name),
            ),
            Ty::Tuple(_) | Ty::Function(..) => (true, false),
        };
        match here.as_slice() {
            [] if certain => Verdict::Outside(Proven(())),
            [] => Verdict::Open(Vec::new()),
            _ => (!table)
                .then(|| self.winner(&here, on, false))
                .flatten()
                .unwrap_or_else(|| self.open(&here, !table && here.len() > 1)),
        }
    }

    /// `<on as Trait>::name` and `Trait::name`.
    pub(super) fn through(&self, on: &Ty, id: TraitId) -> Verdict {
        let Some(&declared) = self
            .index
            .traits
            .get(id)
            .and_then(|def| def.methods.get(self.name))
        else {
            return Verdict::Open(Vec::new());
        };
        let here: Vec<FunctionId> = self
            .rivals()
            .into_iter()
            .filter(|&rival| {
                let rival = &self.index.functions[rival];
                rival.of == Of::Trait(id) && covers(&rival.self_type, on)
            })
            .collect();
        self.implementation(&here, on, id)
            .unwrap_or_else(|| self.through_trait(declared))
    }

    /// Every associated function and method of the repository with this name and form.
    fn rivals(&self) -> Vec<FunctionId> {
        let mut seen = HashSet::new();
        let all = self
            .index
            .by_name
            .get(self.name)
            .map_or(&[][..], Vec::as_slice);
        all.iter()
            .copied()
            .filter(|&id| {
                let function = &self.index.functions[id];
                function.of != Of::Nothing
                    && (function.has_self() || !matches!(self.form, Form::Method(_)))
                    && self.names.reaches(self.from, function.place.module)
                    // a file two crate roots share is read once for each
                    && (matches!(function.self_type, Ty::Own(..)) || seen.insert(&function.callee))
            })
            .collect()
    }

    /// The rivals that a value of this type may have.
    fn applying(&self, rivals: &[FunctionId], step: &Ty) -> Vec<FunctionId> {
        let applies = |function: &Function<'_>| match function.in_trait {
            Some(id) => self.may_implement(id, step),
            None => covers(&function.self_type, step),
        };
        rivals
            .iter()
            .copied()
            .filter(|&id| applies(&self.index.functions[id]))
            .collect()
    }

    fn may_implement(&self, id: TraitId, step: &Ty) -> bool {
        let def = &self.index.traits[id];
        if let Ty::Bound { traits, .. } = step
            && traits.contains(&id)
        {
            return true;
        }
        // a derive or a macro may write the implementation
        def.blocks.iter().any(|block| covers(&block.ty, step))
            || (!matches!(step, Ty::Bound { .. }) && self.index.written.contains(def.name))
    }

    /// Of several functions that may apply at one type, the one that certainly runs.
    fn winner(&self, here: &[FunctionId], step: &Ty, later: bool) -> Option<Verdict> {
        let index = self.index;
        let (own, extensions): (Vec<_>, Vec<_>) = here.iter().copied().partition(|&id| {
            let function = &index.functions[id];
            function.of == Of::Inherent
                || matches!((step, function.in_trait), (Ty::Bound { traits, .. }, Some(of)) if traits.contains(&of))
        });
        let prelude = std_names::for_every_type(self.name);
        if !own.is_empty() {
            let id = self.fitting(&own)?;
            let function = &index.functions[id];
            let path = !matches!(self.form, Form::Method(_));
            // a type's own method comes first only among those that take `self` the same way
            let alike = path
                || (function.takes != Takes::Typed
                    && prelude.is_none_or(|takes| takes == function.takes)
                    && extensions
                        .iter()
                        .all(|&rival| index.functions[rival].takes == function.takes));
            let alone = extensions.is_empty() && (path || prelude.is_none());
            return (alone || (function.plain && alike)).then(|| match function.in_trait {
                Some(_) => self.through_trait(id),
                None => self.one(id),
            });
        }
        // the trait may not be in scope, and then the search goes on
        if later {
            return None;
        }
        let of = index.functions[*extensions.first()?].of;
        if extensions.iter().any(|&id| index.functions[id].of != of) {
            return None;
        }
        let Of::Trait(id) = of else {
            // `impl From<Own> for String` is one of many `String::from`
            return matches!(step, Ty::Own(..))
                .then(|| self.fitting(&extensions).map(|id| self.one(id)))
                .flatten();
        };
        if prelude.is_some() {
            return None;
        }
        self.implementation(&extensions, step, id).or_else(|| {
            // without a written `impl` only a derive or a macro could give it
            let blocks = &index.traits[id].blocks;
            (matches!(step, Ty::Own(..) | Ty::Bound { .. })
                && blocks.iter().any(|block| covers(&block.ty, step)))
            .then(|| index.traits[id].methods.get(self.name))
            .flatten()
            .map(|&declared| self.through_trait(declared))
        })
    }

    /// The function that runs for this type when exactly one unconditional `impl` of the trait
    /// is for it and none is for every type.
    fn implementation(&self, here: &[FunctionId], on: &Ty, id: TraitId) -> Option<Verdict> {
        let index = self.index;
        let concrete = match on {
            Ty::Own(..) => true,
            Ty::Outside(outer, _) => **outer != *NUMBER && **outer != *ITERATOR,
            _ => false,
        };
        let def = &index.traits[id];
        let mut blocks = def.blocks.iter().filter(|block| covers(&block.ty, on));
        let block = blocks.next().filter(|block| concrete && block.plain)?;
        let blanket = !matches!(block.ty, Ty::Own(..) | Ty::Outside(..));
        if blanket || blocks.any(|other| other.node != block.node) {
            return None;
        }
        let mut written = here
            .iter()
            .filter(|&&id| index.functions[id].in_trait.is_none());
        match (written.next(), written.next()) {
            (Some(&only), None) => Some(self.one(only)),
            (None, _) => def
                .methods
                .get(self.name)
                .filter(|&&id| index.functions[id].has_body())
                .map(|&id| self.one(id)),
            _ => None,
        }
    }

    /// The only one, or the only one that takes this number of arguments.
    fn fitting(&self, all: &[FunctionId]) -> Option<FunctionId> {
        if let [only] = all {
            return Some(*only);
        }
        let mut fitting = all
            .iter()
            .filter(|&&id| arguments_fit(&self.index.functions[id], self.form));
        fitting.next().filter(|_| fitting.next().is_none()).copied()
    }

    fn implemented_here(&self, outer: &str) -> bool {
        let written = format!("{outer}::{}", self.name);
        self.index
            .overrides
            .iter()
            .any(|entry| matches!(&entry.method, TraitMethod::Outside(path) if *path == written))
    }

    fn one(&self, id: FunctionId) -> Verdict {
        Verdict::One(id, Proven(self.index.functions[id].callee.clone()))
    }

    fn through_trait(&self, id: FunctionId) -> Verdict {
        Verdict::ThroughTrait(id, Proven(self.index.functions[id].callee.clone()))
    }

    /// A trait's method stands for all its implementations, so they are named with it.
    fn open(&self, found: &[FunctionId], several: bool) -> Verdict {
        let functions = &self.index.functions;
        let traits: HashSet<TraitId> = found
            .iter()
            .filter_map(|&id| functions[id].in_trait)
            .collect();
        let mut all: Vec<FunctionId> = self
            .rivals()
            .into_iter()
            .filter(|id| {
                found.contains(id)
                    || matches!(functions[*id].of, Of::Trait(of) if traits.contains(&of))
            })
            .collect();
        all.sort_unstable();
        if several {
            Verdict::Several(all)
        } else {
            Verdict::Open(all)
        }
    }
}

/// Whether something written for `written` may be for a value of type `step`. Arguments are
/// not compared: `impl Pouch<u8>` may be for any `Pouch`.
fn covers(written: &Ty, step: &Ty) -> bool {
    match (written, step) {
        (Ty::Unknown | Ty::Bound { .. }, _) | (Ty::Tuple(_), Ty::Tuple(_)) => true,
        (Ty::Own(a, _), Ty::Own(b, _)) => a == b,
        // `impl<I: Iterator> Trait for I`
        (Ty::Outside(a, _), _) if **a == *ITERATOR => !matches!(step, Ty::Tuple(_)),
        (Ty::Outside(a, _), Ty::Outside(b, _)) => {
            a == b
                || **b == *ITERATOR
                || if std_names::is_number(a) {
                    **b == *NUMBER
                } else {
                    std_names::canonical(a) == std_names::canonical(b)
                }
        }
        // `impl<F: Fn()> Trait for F`
        (Ty::Function(..), Ty::Outside(outer, _)) => std_names::is_pointer(outer),
        (Ty::Function(..), Ty::Function(..)) => true,
        _ => false,
    }
}
