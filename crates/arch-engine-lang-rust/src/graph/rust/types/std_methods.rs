//! What methods of the standard library return, as data. A row names the types it holds for,
//! the methods, and the shape of the result; one function reads every row. Rows were checked
//! against the library source of Rust 1.100.1 by a script kept outside the repository.

use super::std_inherent::INHERENT;
use super::std_names::{
    ITERATOR, canonical, derefs_to, for_every_type, is_number, is_pointer, listed,
};
use super::ty::{Ty, outside};

/// What a result, a closure parameter or an item is, in terms of the receiver and the arguments.
#[derive(Clone, Copy)]
pub(super) enum Shape {
    /// Not known from the table.
    Unknown,
    /// The receiver's own type.
    Receiver,
    /// The receiver's n-th type argument: `T` of `Vec<T>`, `V` of `HashMap<K, V>`.
    Argument(usize),
    /// The type of the n-th call argument.
    CallArgument(usize),
    /// What the first closure argument returns.
    ClosureResult,
    /// The item of the value the shape describes (`Option<T>` gives `T`).
    Element(&'static Shape),
    /// Depends on the first argument: a number gives `number`, a range gives `range`.
    /// Any other argument is unknown, since the method may then mean something else.
    ByArgument {
        number: &'static Shape,
        range: &'static Shape,
    },
    Num,
    Bool,
    Option(&'static Shape),
    Result(&'static Shape, &'static Shape),
    Iterator(&'static Shape),
    Tuple(&'static [Shape]),
    Named(&'static str, &'static [Shape]),
}

/// Types the row holds for, its methods, and the shape of its result.
type Row = (&'static [&'static str], &'static [&'static str], Shape);

/// Types the closure's methods hold for, the methods, and the closure's parameters in order.
type Closure = (
    &'static [&'static str],
    &'static [&'static str],
    &'static [Shape],
);

// `Vec` and `array` reach the slice rows through `DEREFS`. Only types whose results lead on to
// calls of the analysed code have rows: numbers, text, sets, cells and locks have none.

/// Rows of the standard types. A type with no row for a method gives `Unknown`.
#[rustfmt::skip]
const ROWS: &[Row] = &[
    // Slice methods, reached by `Vec` and `array` through `DEREFS`.
    (&["slice"], &["len", "partition_point"], Shape::Num),
    (&["slice"], &["is_empty", "contains", "starts_with", "ends_with", "is_sorted", "is_sorted_by", "is_sorted_by_key"], Shape::Bool),
    (&["slice"], &["first", "last", "first_mut", "last_mut"], Shape::Option(&Shape::Argument(0))),
    (&["slice"], &["get", "get_mut"], Shape::ByArgument { number: &Shape::Option(&Shape::Argument(0)), range: &Shape::Option(&Shape::Named("slice", &[Shape::Argument(0)])) }),
    (&["slice"], &["split_first", "split_last", "split_first_mut", "split_last_mut"], Shape::Option(&Shape::Tuple(&[Shape::Argument(0), Shape::Named("slice", &[Shape::Argument(0)])]))),
    (&["slice"], &["iter", "iter_mut"], Shape::Iterator(&Shape::Argument(0))),
    (&["slice"], &["windows", "chunks", "chunks_mut", "chunks_exact", "chunks_exact_mut", "rchunks", "rchunks_mut", "rchunks_exact", "rchunks_exact_mut", "chunk_by", "chunk_by_mut", "split", "split_mut", "split_inclusive", "split_inclusive_mut", "rsplit", "rsplit_mut", "splitn", "splitn_mut", "rsplitn", "rsplitn_mut"], Shape::Iterator(&Shape::Named("slice", &[Shape::Argument(0)]))),
    (&["slice"], &["split_at", "split_at_mut"], Shape::Tuple(&[Shape::Named("slice", &[Shape::Argument(0)]), Shape::Named("slice", &[Shape::Argument(0)])])),
    (&["slice"], &["strip_prefix", "strip_suffix"], Shape::Option(&Shape::Named("slice", &[Shape::Argument(0)]))),
    (&["slice"], &["binary_search", "binary_search_by", "binary_search_by_key"], Shape::Result(&Shape::Num, &Shape::Num)),
    (&["slice"], &["to_vec", "to_owned", "repeat"], Shape::Named("Vec", &[Shape::Argument(0)])),
    (&["slice"], &["swap", "reverse", "sort", "sort_by", "sort_by_key", "sort_by_cached_key", "sort_unstable", "sort_unstable_by", "sort_unstable_by_key", "rotate_left", "rotate_right", "fill", "fill_with", "copy_from_slice", "clone_from_slice", "copy_within", "swap_with_slice"], Shape::Tuple(&[])),

    // Vec: own methods; the slice methods come through `DEREFS`.
    (&["Vec"], &["push", "insert", "truncate", "clear", "reserve", "reserve_exact", "shrink_to_fit", "shrink_to", "resize", "extend", "extend_from_slice", "extend_from_within", "append", "retain", "retain_mut", "dedup", "dedup_by", "dedup_by_key", "set_len"], Shape::Tuple(&[])),
    (&["Vec"], &["remove", "swap_remove"], Shape::Argument(0)),
    (&["Vec"], &["pop", "pop_if"], Shape::Option(&Shape::Argument(0))),
    (&["Vec"], &["len", "capacity"], Shape::Num),
    (&["Vec"], &["is_empty"], Shape::Bool),
    (&["Vec"], &["drain", "splice", "extract_if", "into_iter"], Shape::Iterator(&Shape::Argument(0))),
    (&["Vec"], &["split_off", "clone"], Shape::Receiver),
    (&["Vec"], &["as_slice", "as_mut_slice"], Shape::Named("slice", &[Shape::Argument(0)])),

    // Maps.
    (&["HashMap", "BTreeMap", "IndexMap"], &["get", "get_mut", "insert", "remove"], Shape::Option(&Shape::Argument(1))),
    (&["HashMap", "BTreeMap", "IndexMap"], &["get_key_value", "remove_entry"], Shape::Option(&Shape::Tuple(&[Shape::Argument(0), Shape::Argument(1)]))),
    (&["HashMap", "BTreeMap", "IndexMap"], &["contains_key", "is_empty"], Shape::Bool),
    (&["HashMap", "BTreeMap", "IndexMap"], &["len"], Shape::Num),
    (&["HashMap"], &["capacity"], Shape::Num),
    (&["HashMap"], &["drain"], Shape::Iterator(&Shape::Tuple(&[Shape::Argument(0), Shape::Argument(1)]))),
    (&["HashMap"], &["reserve", "shrink_to_fit"], Shape::Tuple(&[])),
    (&["HashMap", "BTreeMap", "IndexMap"], &["keys", "into_keys"], Shape::Iterator(&Shape::Argument(0))),
    (&["HashMap", "BTreeMap", "IndexMap"], &["values", "values_mut", "into_values"], Shape::Iterator(&Shape::Argument(1))),
    (&["HashMap", "BTreeMap", "IndexMap"], &["iter", "iter_mut", "into_iter"], Shape::Iterator(&Shape::Tuple(&[Shape::Argument(0), Shape::Argument(1)]))),
    (&["HashMap", "BTreeMap", "IndexMap"], &["clear", "retain", "extend"], Shape::Tuple(&[])),
    (&["HashMap", "BTreeMap", "IndexMap"], &["clone"], Shape::Receiver),
    (&["BTreeMap"], &["first_key_value", "last_key_value", "pop_first", "pop_last"], Shape::Option(&Shape::Tuple(&[Shape::Argument(0), Shape::Argument(1)]))),
    (&["BTreeMap"], &["range", "range_mut"], Shape::Iterator(&Shape::Tuple(&[Shape::Argument(0), Shape::Argument(1)]))),
    (&["IndexMap"], &["get_index"], Shape::Option(&Shape::Tuple(&[Shape::Argument(0), Shape::Argument(1)]))),
    (&["IndexMap"], &["get_index_of"], Shape::Option(&Shape::Num)),

    // Option.
    (&["Option"], &["is_some", "is_none"], Shape::Bool),
    (&["Option"], &["is_some_and", "is_none_or"], Shape::Bool),
    (&["Option"], &["as_ref", "as_mut", "take", "take_if", "replace", "filter", "or", "or_else", "xor", "inspect", "copied", "cloned", "clone"], Shape::Receiver),
    (&["Option"], &["expect", "unwrap", "unwrap_or", "unwrap_or_else", "unwrap_or_default", "unwrap_unchecked", "insert", "get_or_insert", "get_or_insert_with", "get_or_insert_default"], Shape::Argument(0)),
    (&["Option"], &["flatten"], Shape::Argument(0)),
    (&["Option"], &["map"], Shape::Option(&Shape::ClosureResult)),
    (&["Option"], &["map_or", "map_or_else"], Shape::ClosureResult),
    (&["Option"], &["and_then"], Shape::ClosureResult),
    (&["Option"], &["and"], Shape::CallArgument(0)),
    (&["Option"], &["ok_or"], Shape::Result(&Shape::Argument(0), &Shape::CallArgument(0))),
    (&["Option"], &["ok_or_else"], Shape::Result(&Shape::Argument(0), &Shape::ClosureResult)),
    (&["Option"], &["iter", "iter_mut", "into_iter"], Shape::Iterator(&Shape::Argument(0))),

    // Result.
    (&["Result"], &["is_ok", "is_err", "is_ok_and", "is_err_and"], Shape::Bool),
    (&["Result"], &["ok"], Shape::Option(&Shape::Argument(0))),
    (&["Result"], &["err"], Shape::Option(&Shape::Argument(1))),
    (&["Result"], &["as_ref", "as_mut", "clone", "copied", "cloned", "inspect", "inspect_err"], Shape::Receiver),
    (&["Result"], &["map"], Shape::Result(&Shape::ClosureResult, &Shape::Argument(1))),
    (&["Result"], &["map_err"], Shape::Result(&Shape::Argument(0), &Shape::ClosureResult)),
    (&["Result"], &["map_or", "map_or_else"], Shape::ClosureResult),
    (&["Result"], &["and_then", "or_else"], Shape::ClosureResult),
    (&["Result"], &["and", "or"], Shape::CallArgument(0)),
    (&["Result"], &["expect", "unwrap", "unwrap_or", "unwrap_or_else", "unwrap_or_default", "unwrap_unchecked"], Shape::Argument(0)),
    (&["Result"], &["expect_err", "unwrap_err", "unwrap_err_unchecked"], Shape::Argument(1)),
    (&["Result"], &["iter", "iter_mut", "into_iter"], Shape::Iterator(&Shape::Argument(0))),

    // Iterators. `ITERATOR` stands for any iterator: its rows are those of the `Iterator` trait.
    (&[ITERATOR], &["next", "next_back", "last", "nth", "max", "min", "max_by", "min_by", "max_by_key", "min_by_key", "reduce", "find", "rfind"], Shape::Option(&Shape::Argument(0))),
    (&[ITERATOR], &["count"], Shape::Num),
    (&[ITERATOR], &["position", "rposition"], Shape::Option(&Shape::Num)),
    (&[ITERATOR], &["any", "all", "eq", "ne", "lt", "le", "gt", "ge", "is_sorted", "is_sorted_by", "is_sorted_by_key"], Shape::Bool),
    (&[ITERATOR], &["fold", "rfold"], Shape::CallArgument(0)),
    (&[ITERATOR], &["map"], Shape::Iterator(&Shape::ClosureResult)),
    (&[ITERATOR], &["map_while", "filter_map", "flat_map", "scan"], Shape::Iterator(&Shape::Element(&Shape::ClosureResult))),
    (&[ITERATOR], &["find_map"], Shape::ClosureResult),
    (&[ITERATOR], &["filter", "skip", "take", "rev", "cycle", "fuse", "peekable", "step_by", "skip_while", "take_while", "inspect", "by_ref", "cloned", "copied", "into_iter"], Shape::Receiver),
    (&[ITERATOR], &["chain"], Shape::Iterator(&Shape::Argument(0))),
    (&[ITERATOR], &["zip"], Shape::Iterator(&Shape::Tuple(&[Shape::Argument(0), Shape::Element(&Shape::CallArgument(0))]))),
    (&[ITERATOR], &["enumerate"], Shape::Iterator(&Shape::Tuple(&[Shape::Num, Shape::Argument(0)]))),
    (&[ITERATOR], &["flatten"], Shape::Iterator(&Shape::Element(&Shape::Argument(0)))),
    (&[ITERATOR], &["for_each"], Shape::Tuple(&[])),
    (&[ITERATOR], &["size_hint"], Shape::Tuple(&[Shape::Num, Shape::Option(&Shape::Num)])),

    (&["BTreeMap"], &["split_off"], Shape::Receiver),
];

/// Closure arguments: what the closure's parameters are.
#[rustfmt::skip]
const CLOSURES: &[Closure] = &[
    (&["Vec"], &["retain", "retain_mut", "extract_if"], &[Shape::Argument(0)]),
    (&["Vec"], &["dedup_by_key"], &[Shape::Argument(0)]),
    (&["Vec"], &["dedup_by"], &[Shape::Argument(0), Shape::Argument(0)]),
    (&["slice"], &["sort_by", "sort_unstable_by", "chunk_by", "chunk_by_mut", "is_sorted_by"], &[Shape::Argument(0), Shape::Argument(0)]),
    (&["slice"], &["sort_by_key", "sort_unstable_by_key", "sort_by_cached_key", "binary_search_by", "binary_search_by_key", "partition_point", "is_sorted_by_key", "split", "split_mut", "split_inclusive", "split_inclusive_mut", "rsplit", "rsplit_mut", "splitn", "splitn_mut", "rsplitn", "rsplitn_mut"], &[Shape::Argument(0)]),
    (&["HashMap", "BTreeMap", "IndexMap"], &["retain", "extract_if"], &[Shape::Argument(0), Shape::Argument(1)]),
    (&["Option"], &["map", "map_or", "and_then", "filter", "inspect", "is_some_and", "is_none_or", "take_if"], &[Shape::Argument(0)]),
    (&["Result"], &["map", "map_or", "and_then", "inspect", "is_ok_and"], &[Shape::Argument(0)]),
    (&["Result"], &["map_err", "or_else", "inspect_err", "is_err_and", "unwrap_or_else"], &[Shape::Argument(1)]),
    (&[ITERATOR], &["map", "filter", "filter_map", "flat_map", "map_while", "inspect", "take_while", "skip_while", "position", "rposition", "any", "all", "find", "find_map", "rfind", "for_each", "try_for_each", "max_by_key", "min_by_key", "partition", "is_sorted_by_key"], &[Shape::Argument(0)]),
    (&[ITERATOR], &["max_by", "min_by", "reduce", "is_sorted_by"], &[Shape::Argument(0), Shape::Argument(0)]),
    (&[ITERATOR], &["fold", "rfold", "try_fold", "scan"], &[Shape::Unknown, Shape::Argument(0)]),
];

/// The item of `for` and of the iterator adaptors that take any iterable.
#[rustfmt::skip]
const ITEMS: &[Row] = &[
    (&["Vec", "VecDeque", "slice", "array", "HashSet", "BTreeSet", "Option", "Result", ITERATOR], &[], Shape::Argument(0)),
    (&["HashMap", "BTreeMap", "IndexMap"], &[], Shape::Tuple(&[Shape::Argument(0), Shape::Argument(1)])),
];

/// Types whose methods are reached by their own names before those of their target.
#[rustfmt::skip]
const OWN_METHODS: &[(&str, &[&str])] = &[
    ("Box", &["clone", "as_ref", "as_mut", "borrow", "borrow_mut"]), ("Rc", &["clone", "as_ref", "borrow"]), ("Arc", &["clone", "as_ref", "borrow"]), ("Cow", &["clone", "into_owned", "to_mut"]),
];

/// The entry of `table` for `method` on the first of `candidates(name)` that has one.
fn lookup<'a, T>(table: &'a [(&[&str], &[&str], T)], name: &str, method: &str) -> Option<&'a T> {
    std::iter::once(name)
        .chain(derefs_to(name))
        .find_map(|candidate| {
            table
                .iter()
                .find(|(types, methods, _)| listed(types, candidate) && listed(methods, method))
                .map(|(_, _, value)| value)
        })
}

/// The pointer's own method (`Rc::clone`, `Box::as_mut`), not one of its target.
pub(super) fn is_own_method(name: &str, method: &str) -> bool {
    let name = canonical(name);
    OWN_METHODS
        .iter()
        .any(|(owner, methods)| *owner == name && listed(methods, method))
}

/// Whether a type from outside certainly has the method itself. `Box` has `clone` only if its
/// content has.
pub(super) fn has(ty: &Ty, method: &str) -> bool {
    let Ty::Outside(name, _) = ty else {
        return false;
    };
    let name = canonical(name);
    if is_pointer(name) {
        return is_own_method(name, method) && (method != "clone" || matches!(name, "Rc" | "Arc"));
    }
    let named = INHERENT
        .iter()
        .any(|(owner, methods)| *owner == name && listed(methods, method));
    named || lookup(ROWS, name, method).is_some()
}

/// Whether any standard type or trait in the lists has a method of this name.
pub(in crate::graph::rust) fn is_standard_name(method: &str) -> bool {
    for_every_type(method).is_some()
        || INHERENT.iter().any(|(_, methods)| listed(methods, method))
        || ROWS.iter().any(|(_, methods, _)| listed(methods, method))
}

/// The result of `receiver.method(arguments)`; `Unknown` without a row.
pub(super) fn result(receiver: &Ty, method: &str, arguments: &[Ty]) -> Ty {
    let Ty::Outside(name, _) = receiver else {
        return Ty::Unknown;
    };
    let name = canonical(name);
    if is_pointer(name) && !is_own_method(name, method) {
        let target = receiver.behind_pointers();
        return if target == receiver {
            Ty::Unknown
        } else {
            result(target, method, arguments)
        };
    }
    lookup(ROWS, name, method).map_or(Ty::Unknown, |shape| evaluate(shape, receiver, arguments))
}

/// The types a closure argument of this method receives.
pub(super) fn closure_parameters(receiver: &Ty, method: &str) -> Vec<Ty> {
    let receiver = receiver.behind_pointers();
    let Ty::Outside(name, _) = receiver else {
        return Vec::new();
    };
    let parameters = lookup(CLOSURES, canonical(name), method);
    parameters.map_or(Vec::new(), |list| {
        list.iter().map(|p| evaluate(p, receiver, &[])).collect()
    })
}

/// What `for` and `flatten` take out of a value.
pub(super) fn element(ty: &Ty) -> Ty {
    let Ty::Outside(name, _) = ty else {
        return Ty::Unknown;
    };
    let name = canonical(name);
    ITEMS
        .iter()
        .find(|(types, _, _)| listed(types, name))
        .map_or(Ty::Unknown, |(_, _, shape)| evaluate(shape, ty, &[]))
}

fn evaluate(shape: &Shape, receiver: &Ty, arguments: &[Ty]) -> Ty {
    let all = |shapes: &[Shape]| {
        shapes
            .iter()
            .map(|inner| evaluate(inner, receiver, arguments))
            .collect::<Vec<_>>()
    };
    match *shape {
        Shape::Unknown => Ty::Unknown,
        Shape::Receiver => receiver.clone(),
        Shape::Argument(n) => receiver.argument(n),
        Shape::CallArgument(n) => arguments.get(n).cloned().unwrap_or_default(),
        Shape::ClosureResult => arguments
            .iter()
            .find_map(|argument| match argument {
                Ty::Function(_, result) => Some((**result).clone()),
                _ => None,
            })
            .unwrap_or_default(),
        Shape::Element(inner) => element(&evaluate(inner, receiver, arguments)),
        Shape::ByArgument { number, range } => {
            let pick = |shape: &Shape| evaluate(shape, receiver, arguments);
            match arguments.first() {
                Some(Ty::Outside(n, _)) if is_number(n) => pick(number),
                Some(Ty::Outside(n, _)) if n.starts_with("Range") => pick(range),
                _ => Ty::Unknown,
            }
        }
        Shape::Num => outside("num", Vec::new()),
        Shape::Bool => outside("bool", Vec::new()),
        Shape::Option(inner) => outside("Option", vec![evaluate(inner, receiver, arguments)]),
        Shape::Result(ok, err) => {
            let parts = [ok, err].map(|inner| evaluate(inner, receiver, arguments));
            outside("Result", parts.to_vec())
        }
        Shape::Iterator(item) => outside(ITERATOR, vec![evaluate(item, receiver, arguments)]),
        Shape::Tuple(items) => Ty::Tuple(all(items)),
        Shape::Named(name, args) => outside(name, all(args)),
    }
}
