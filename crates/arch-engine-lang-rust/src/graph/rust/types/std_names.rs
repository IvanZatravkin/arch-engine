//! The standard library types whose names say how their methods are found.

/// How a method takes `self`.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Takes {
    Nothing,
    Value,
    Ref,
    RefMut,
    /// `self: Box<Self>`.
    Typed,
}

/// The name of every iterator the table returns; the real type is not known.
pub(super) const ITERATOR: &str = "<iterator>";

/// Pointers whose methods are those of their first type argument.
#[rustfmt::skip]
const POINTERS: &[&str] = &[
    "Box", "Rc", "Arc", "Cow", "Ref", "RefMut", "MutexGuard", "RwLockReadGuard", "RwLockWriteGuard",
];

/// What the rows of a type also apply to when they do not list a method: `Vec` reaches the
/// slice's methods, `String` the string's.
const DEREFS: &[(&str, &str)] = &[("Vec", "slice"), ("array", "slice"), ("String", "str")];

#[rustfmt::skip]
const NUMBERS: &[&str] = &[
    "i8", "i16", "i32", "i64", "i128", "isize", "u8", "u16", "u32", "u64", "u128", "usize", "f32", "f64",
];

/// Written names that are another standard type under a different name.
const ALIASES: &[(&str, &str)] = &[("FxHashMap", "HashMap"), ("FxHashSet", "HashSet")];

/// Types that do not deref to what they hold, so that no method of theirs is one of its methods.
#[rustfmt::skip]
const KNOWN: &[&str] = &[
    "Vec", "slice", "array", "str", "String", "Option", "Result", "HashMap", "HashSet", "BTreeMap", "BTreeSet", "VecDeque", "IndexMap", "IndexSet", "bool", "char", "num", ITERATOR,
];

/// Traits whose bound gives a value no way to a type of the repository. Any other trait from
/// outside may, as `Deref` and `AsRef` do.
#[rustfmt::skip]
const LEAD_NOWHERE: &[&str] = &[
    "Any", "Binary", "Clone", "Copy", "Debug", "Default", "Deserialize", "DeserializeOwned", "Display", "Eq", "Error", "From", "FromStr", "Hash", "Hasher", "Into", "LowerHex", "Ord", "PartialEq", "PartialOrd", "Read", "Seek", "Send", "Serialize", "Sized", "Sync", "ToString", "TryFrom", "TryInto", "Unpin", "UnwindSafe", "RefUnwindSafe", "UpperHex", "Write",
];

/// Methods that traits of the standard library give to every type, or to every type with a
/// common derive.
#[rustfmt::skip]
const FOR_EVERY_TYPE: &[(&str, Takes)] = &[
    ("into", Takes::Value), ("try_into", Takes::Value), ("to_string", Takes::Ref), ("to_owned", Takes::Ref), ("clone", Takes::Ref), ("borrow", Takes::Ref), ("borrow_mut", Takes::RefMut),
];

pub(super) fn leads_nowhere(name: &str) -> bool {
    listed(LEAD_NOWHERE, name)
}

pub(super) fn for_every_type(method: &str) -> Option<Takes> {
    let mut all = FOR_EVERY_TYPE.iter();
    all.find(|(name, _)| *name == method)
        .map(|(_, takes)| *takes)
}

/// A written number type, or `num` where the width is not known.
pub(super) fn is_number(name: &str) -> bool {
    canonical(name) == "num"
}

/// Written number names are `num`; aliases of standard types are their target.
pub(super) fn canonical(name: &str) -> &str {
    if listed(NUMBERS, name) {
        return "num";
    }
    ALIASES
        .iter()
        .find(|(alias, _)| *alias == name)
        .map_or(name, |(_, target)| *target)
}

pub(super) fn listed(names: &[&str], name: &str) -> bool {
    names.contains(&name)
}

/// `Box`, `Rc`, `Arc` and the others whose methods are mostly those of their argument.
pub(super) fn is_pointer(name: &str) -> bool {
    listed(POINTERS, canonical(name))
}

/// Whether a value of this type never offers the methods of what it holds.
pub(super) fn keeps_to_itself(name: &str) -> bool {
    listed(KNOWN, canonical(name))
}

/// The type whose methods are tried next: `str` for `String`, `slice` for `Vec`.
pub(super) fn derefs_to(name: &str) -> Option<&'static str> {
    let name = canonical(name);
    DEREFS
        .iter()
        .find(|(from, _)| *from == name)
        .map(|(_, to)| *to)
}
