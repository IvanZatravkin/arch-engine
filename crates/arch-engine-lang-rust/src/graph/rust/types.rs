//! Which function a call reaches: written types, followed from the signature into the body.
//! What the types do not settle keeps its candidates, so that no caller is hidden.

mod body;
mod call;
mod expr;
mod index;
mod lookup;
mod pattern;
mod places;
mod proof;
mod signatures;
mod std_inherent;
mod std_methods;
mod std_names;
mod ty;

use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use tree_sitter::Tree;

use crate::rust::cargo_facts::Cargo;
use arch_engine_types::graph::ProviderError;

use super::macros::{Readable, Unread};
use super::syntax::Src;
use super::uses::Names;

pub(super) use places::{Leads, Use, WrittenPath};
pub(super) use proof::Proven;
pub(super) use std_methods::is_standard_name;

/// A declaration, found again among the emitted entities by file, name and end: a start may
/// belong to an attribute, an end never does.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(super) struct Callee {
    pub file: String,
    pub name: String,
    /// 1-based line and UTF-16 column, as `Span` has them.
    pub end: (u32, u32),
}

/// What is known about one call, or about one name in a macro that could not be read.
#[derive(Clone, Debug, PartialEq)]
pub(super) enum Outcome {
    Settled(Proven<Callee>),
    /// A trait's own declaration: any implementation may run.
    ThroughTrait(Proven<Callee>),
    /// Only when the origin of the type or path is settled.
    External(Proven<()>),
    /// A closure or function parameter of the enclosing function.
    Local,
    /// A name in a file that no crate reaches: it may mean every function called that.
    OutsideTree,
    Open {
        reason: Open,
        candidates: Vec<Callee>,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Open {
    /// A method on a type that is not known.
    Dispatch,
    /// Several declarations fit.
    Ambiguous,
    /// A path that leads to no known declaration.
    Unresolved,
    /// A name inside a macro that could not be read.
    UnreadMacro,
    /// A function handed on as a value; who calls it is not known.
    Value,
}

pub(super) struct CallResolution {
    pub file: String,
    /// Start of the relation where it has no site of its own.
    pub start: (u32, u32),
    /// End of the call expression: the key of its call site.
    pub end: (u32, u32),
    /// The callee as `callee_name` writes it.
    pub text: String,
    /// The last segment or the method's name.
    pub name: Option<String>,
    pub detail: Option<String>,
    pub outcome: Outcome,
}

/// An implementation and the trait's method it stands for.
pub(super) struct Override {
    pub implementation: Callee,
    pub method: TraitMethod,
}

pub(super) enum TraitMethod {
    Own(Callee),
    /// `PartialEq::eq`: language constructs may call it without a call in the text.
    Outside(String),
}

pub(super) struct Calls {
    /// Calls, macro names and function values, in module order.
    pub calls: Vec<CallResolution>,
    pub overrides: Vec<Override>,
    /// Which file uses what another one declares, apart from who calls what.
    pub uses: BTreeSet<Use>,
    /// The files that paths written in full lead to without a `use`.
    pub written: Vec<WrittenPath>,
}

/// One file as this pass reads it. Positions in `readable` equal those in `src`.
pub(super) struct Source<'t> {
    pub src: Src<'t>,
    pub tree: &'t Tree,
    /// Present only when the file has macros that could be read.
    pub readable: Option<&'t Readable>,
    /// Names and paths in the macros that could not.
    pub unread: &'t Unread,
}

/// Every call of the repository, decided once.
pub(super) fn resolve_calls(
    names: &Names<'_>,
    sources: &BTreeMap<&str, Source<'_>>,
    cargo: &Cargo,
) -> Result<Calls, ProviderError> {
    let mut index = index::Index::build(names, sources);
    signatures::fill(&mut index, names);
    let functions = index.functions.iter().enumerate();
    let constants = index.constants.iter().enumerate();
    let mut parts: Vec<(ty::ModuleId, body::Part)> = functions
        .map(|(id, function)| (function.place.module, body::Part::Function(id)))
        .chain(
            constants
                // A constant inside a block is walked with the function around it.
                .filter(|(_, written)| {
                    written
                        .node
                        .parent()
                        .is_none_or(|parent| parent.kind() != "block")
                })
                .map(|(id, written)| (written.place.module, body::Part::Constant(id))),
        )
        .collect();
    parts.sort_by_key(|(module, _)| *module);
    let found = super::in_parallel(
        &parts,
        || (),
        |_, (_, part)| body::walk(&index, names, sources, *part),
    )?;
    let (uses, unread, written) = places::read(&index, names, sources, cargo)?;
    Ok(Calls {
        calls: once_per_place(found.into_iter().flatten().chain(unread)),
        overrides: distinct(std::mem::take(&mut index.overrides)),
        uses,
        written,
    })
}

/// A file that several crate roots reach is read once for each; each place is reported once,
/// and readings that disagree leave it open.
fn once_per_place(found: impl Iterator<Item = CallResolution>) -> Vec<CallResolution> {
    let mut calls: Vec<CallResolution> = Vec::new();
    let mut places = HashMap::new();
    for call in found {
        // A name without a call site of its own is told apart by where it starts.
        let own_start = matches!(
            call.outcome,
            Outcome::OutsideTree
                | Outcome::Open {
                    reason: Open::UnreadMacro | Open::Value,
                    ..
                }
        )
        .then(|| (call.start, call.name.clone()));
        match places.entry((call.file.clone(), call.end, own_start)) {
            Entry::Vacant(place) => {
                place.insert(calls.len());
                calls.push(call);
            }
            Entry::Occupied(place) => combine(&mut calls[*place.get()].outcome, call.outcome),
        }
    }
    calls
}

fn combine(known: &mut Outcome, other: Outcome) {
    if *known == other {
        return;
    }
    let reason = match (&*known, &other) {
        (Outcome::Open { reason, .. }, _) | (_, Outcome::Open { reason, .. }) => *reason,
        _ => Open::Ambiguous,
    };
    let mut candidates = Vec::new();
    for outcome in [std::mem::replace(known, Outcome::Local), other] {
        let callees = match outcome {
            Outcome::Settled(callee) | Outcome::ThroughTrait(callee) => vec![callee.into_inner()],
            Outcome::Open { candidates, .. } => candidates,
            Outcome::External(_) | Outcome::Local | Outcome::OutsideTree => Vec::new(),
        };
        for callee in callees {
            if !candidates.contains(&callee) {
                candidates.push(callee);
            }
        }
    }
    *known = Outcome::Open { reason, candidates };
}

fn distinct(overrides: Vec<Override>) -> Vec<Override> {
    let mut seen = HashSet::new();
    overrides
        .into_iter()
        .filter(|found| {
            let method = match &found.method {
                TraitMethod::Own(callee) => (Some(callee.clone()), None),
                TraitMethod::Outside(path) => (None, Some(path.clone())),
            };
            seen.insert((found.implementation.clone(), method))
        })
        .collect()
}
