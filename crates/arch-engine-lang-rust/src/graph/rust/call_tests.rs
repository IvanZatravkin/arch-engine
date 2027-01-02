//! Which function a call reaches, asked of the whole provider. One case per cause.

use super::tests::snapshot;
use super::*;

const MANIFEST: &str = "[package]\nname = \"garden\"\nversion = \"0.1.0\"\nedition = \"2024\"\n";

/// Shared by most cases: two types whose methods have the same names.
const PLANTS: &str = "
pub struct Rose { pub age: u32 }
pub struct Fern;
impl Rose { pub fn new() -> Self { Rose { age: 1 } } pub fn water(&mut self) {} pub fn trim(&self, by: u32) -> Fern { Fern } }
impl Fern { pub fn new() -> Self { Fern } pub fn water(&mut self) {} }
";

struct Case {
    cause: &'static str,
    code: &'static str,
    /// The callee as the text has it, and where the call goes.
    calls: &'static [(&'static str, &'static str)],
}

fn answers(code: &str) -> Vec<(String, String)> {
    answers_of(MANIFEST, &[("src/lib.rs", &format!("{PLANTS}{code}"))])
}

/// `line` of the call is not needed: every callee text occurs once per case.
fn answers_of(manifest: &str, files: &[(&str, &str)]) -> Vec<(String, String)> {
    let mut files: BTreeMap<String, String> = files
        .iter()
        .map(|(file, text)| (file.to_string(), text.to_string()))
        .collect();
    files.insert("Cargo.toml".to_string(), manifest.to_string());
    let out = RustProvider::new().collect(&snapshot(files)).unwrap();
    let name = |id: &str| {
        let found = out.entities.iter().find(|entity| entity.id == id).unwrap();
        found
            .qualified_name
            .clone()
            .or(found.name.clone())
            .unwrap_or_default()
    };
    let text = |id: &str| {
        let site = out.entities.iter().find(|entity| entity.id == id);
        site.and_then(|site| site.text.clone())
    };
    out.relations
        .iter()
        .filter(|relation| relation.kind == "calls")
        .map(|relation| {
            let attrs = relation.attrs.as_ref().unwrap();
            let reason = attrs["reason"].as_str().unwrap_or_default();
            let target = match (&relation.to, attrs["via"].as_str()) {
                (Some(to), Some(_)) => format!("trait {}", name(to)),
                (Some(to), None) => name(to),
                (None, _) if relation.resolved => reason.to_string(),
                (None, _) if attrs["candidates"].is_null() => {
                    format!("{reason} {}", attrs["calleeName"].as_str().unwrap_or("any"))
                }
                (None, _) => {
                    let candidates = attrs["candidates"].as_array().unwrap();
                    let mut names: Vec<String> = candidates
                        .iter()
                        .map(|id| name(id.as_str().unwrap()))
                        .collect();
                    names.sort();
                    format!("{reason}: {}", names.join(" "))
                }
            };
            let written = text(&relation.from).or(relation.to_text.clone());
            (written.unwrap_or_default(), target)
        })
        .collect()
}

const CASES: &[Case] = &[
    Case {
        cause: "a method that a macro writes is not certain to come from outside",
        code: "macro_rules! more { () => { impl Rose { pub fn graft(&self) {} } } }
more!();
fn f(rose: Rose) { rose.graft(); }",
        calls: &[("rose.graft", "dispatch: ")],
    },
    Case {
        cause: "a module with two forms under `cfg` leaves its names open",
        code: "#[cfg(a)] mod bed { pub struct Cell; impl Cell { pub fn make(n: u32) {} } }
#[cfg(not(a))] mod bed { pub use std::cell::Cell; }
use bed::Cell;
fn f() { Cell::make(1); }",
        calls: &[("Cell::make", "unresolved: bed.impl Cell.make")],
    },
    Case {
        cause: "one `From` for a standard type is not every `from` of it",
        code: "impl From<Fern> for String { fn from(_: Fern) -> String { String::new() } }
fn f() { String::from(1); }",
        calls: &[("String::from", "unresolved: impl From<Fern> for String.from")],
    },
    Case {
        cause: "an open call under another name lists the function it was renamed from",
        code: "mod beds { pub fn dig(n: u32) {} }
use beds::dig as spade;
macro_rules! run { ($call:expr) => { $call } }
fn f() { run!(spade(1)); }",
        calls: &[("spade", "unread-macro: beds.dig")],
    },
    Case {
        cause: "a branch that returns says nothing about the value",
        code: "fn f(n: Option<u32>) {
let rose = match n { Some(_) => Rose::new(), None => { return; } };
rose.water(); }",
        calls: &[("rose.water", "impl Rose.water")],
    },
    Case {
        cause: "a parameter, a field chain and a result carry their type",
        code: "fn f(mut rose: Rose) { rose.water(); rose.trim(2).water(); }",
        calls: &[
            ("rose.water", "impl Rose.water"),
            ("rose.trim", "impl Rose.trim"),
            (".water", "impl Fern.water"),
        ],
    },
    Case {
        cause: "`_` holds a place in a pattern",
        code: "struct Pair(Rose, Fern);
fn f(pair: (Rose, Fern), other: Pair) { let (_, mut a) = pair; a.water(); let Pair(_, mut b) = other; b.water(); }
fn g(all: Vec<(Rose, Fern)>) { all.into_iter().for_each(|(_, mut c)| c.water()); }",
        calls: &[
            ("a.water", "impl Fern.water"),
            ("b.water", "impl Fern.water"),
            ("c.water", "impl Fern.water"),
        ],
    },
    Case {
        cause: "a raw pointer leads to its target, and is not an outside type",
        code: "fn f(at: *mut Rose) { let rose = unsafe { &mut *at }; rose.water(); }
fn g(at: *mut Rose) { at.water(); }",
        calls: &[
            ("rose.water", "impl Rose.water"),
            ("at.water", "dispatch: impl Fern.water impl Rose.water"),
        ],
    },
    Case {
        cause: "a local closure hides a function of the same name",
        code: "fn helper(n: u32) -> u32 { n }
fn f() { let helper = |n: u32| n + 1; helper(1); }
fn g() { self::helper(2); }",
        calls: &[("helper", "local"), ("self::helper", "helper")],
    },
    Case {
        cause: "an associated function is found through the type, `Self` and an alias",
        code: "type Plant = Rose;
impl Rose { fn twin() -> Self { Self::new() } }
fn f() { Plant::new().water(); Fern::new(); Vec::<u32>::new(); }",
        calls: &[
            ("Self::new", "impl Rose.new"),
            ("Plant::new", "impl Rose.new"),
            ("Fern::new", "impl Fern.new"),
            (".water", "impl Rose.water"),
            ("Vec::new", "external"),
        ],
    },
    Case {
        cause: "a function and a method of one name in one file",
        code: "fn water() {} fn f() { water(); }",
        calls: &[("water", "water")],
    },
    Case {
        cause: "a macro of the standard library is read, the guard of `matches!` is not",
        code: "fn ripe(n: u32) -> bool { true } fn old(n: u32) -> bool { true }
fn f(rose: Rose, n: u32) { assert!(ripe(n)); matches!(n, 1 if old(n)); }",
        calls: &[("ripe", "ripe"), ("old", "unread-macro: old")],
    },
    Case {
        cause: "an unread macro in a read one lists its names, and no other function",
        code: "fn sow() -> u32 { 1 } fn f() { assert_eq!(json!([sow()]), 1); }",
        calls: &[("json!", "unresolved: "), ("sow", "unread-macro: sow")],
    },
    Case {
        cause: "a macro of the repository is not read, whatever its name",
        code: "fn sow() {} fn reap() {}
macro_rules! ensure { ($f:ident) => { $f(); reap() } }
fn f() { ensure!(sow); }",
        calls: &[("sow", "unread-macro: sow"), ("reap", "unread-macro: reap")],
    },
    Case {
        cause: "an unknown type keeps the candidates that fit by number of arguments",
        code: "fn f() { let plant = outside_crate::find(); plant.water(); plant.trim(); plant.trim(3); plant.fold(); }",
        calls: &[
            ("plant.water", "dispatch: impl Fern.water impl Rose.water"),
            ("plant.trim", "dispatch: "),
            ("plant.trim", "dispatch: impl Rose.trim"),
            ("plant.fold", "dispatch: "),
        ],
    },
    Case {
        cause: "a call through a trait names the trait's declaration",
        code: "trait Grow { fn grow(&self); }
impl Grow for Rose { fn grow(&self) {} }
fn f(any: &dyn Grow, rose: Rose) { any.grow(); rose.grow(); }
fn g<T: Grow>(some: T) { some.grow(); }",
        calls: &[
            ("any.grow", "trait Grow.grow"),
            ("rose.grow", "impl Grow for Rose.grow"),
            ("some.grow", "trait Grow.grow"),
        ],
    },
    Case {
        cause: "a function handed on as a value may be called",
        code: "fn double(n: u32) -> u32 { n * 2 } fn f(all: Vec<u32>) { all.iter().copied().map(double); }",
        calls: &[("double", "value: double")],
    },
    Case {
        cause: "a method of a known outside type goes outside",
        code: "fn f(names: Vec<String>) { names.len(); }",
        calls: &[("names.len", "external")],
    },
    Case {
        cause: "a method of an inherited or derived trait is open, never outside",
        code: "trait Grow { fn grow(&self) {} } trait Bloom: Grow { fn bloom(&self); }
#[derive(Grow)] struct Tulip;
fn f<T: Bloom>(some: T, any: &dyn Bloom, tulip: Tulip) { some.grow(); any.grow(); tulip.grow(); Tulip::grow(&tulip); any.bloom(); }",
        calls: &[
            ("some.grow", "dispatch: Grow.grow"),
            ("any.grow", "dispatch: Grow.grow"),
            ("tulip.grow", "dispatch: Grow.grow"),
            ("Tulip::grow", "unresolved: Grow.grow"),
            ("any.bloom", "trait Bloom.bloom"),
        ],
    },
    Case {
        cause: "a derived method or a derived `Deref` comes before what the target offers",
        code: "trait Grow { fn grow(&self) {} }
struct Bud; impl Bud { fn grow(&self) {} fn open(&self) {} }
#[derive(Grow)] struct Pot(Bud); impl std::ops::Deref for Pot { type Target = Bud; }
#[derive(Deref)] struct Jar(Bud);
fn f(pot: Pot, jar: Jar) { pot.grow(); pot.open(); jar.open(); }",
        calls: &[
            ("pot.grow", "dispatch: Grow.grow impl Bud.grow"),
            ("pot.open", "impl Bud.open"),
            ("jar.open", "dispatch: impl Bud.open"),
        ],
    },
    Case {
        cause: "the parameters of an `impl` are not those of the type",
        code: "struct Pair<A, B>(A, B); impl<B, A> std::ops::Deref for Pair<B, A> { type Target = B; }
fn f(pair: Pair<Rose, Fern>) { pair.water(); }",
        calls: &[("pair.water", "dispatch: impl Fern.water impl Rose.water")],
    },
    Case {
        cause: "an array has the methods written for slices",
        code: "trait Grow { fn grow(&self); } impl Grow for [Rose] { fn grow(&self) {} }
fn f(beds: [Rose; 2]) { beds.grow(); let first = beds.first().unwrap(); first.trim(1); }",
        calls: &[
            ("beds.grow", "impl Grow for [Rose].grow"),
            ("first.trim", "impl Rose.trim"),
        ],
    },
    Case {
        cause: "a function declared in an `extern` block is a function of the repository",
        code: "unsafe extern \"C\" { fn dig(n: u32); } fn f() { unsafe { dig(1); } }",
        calls: &[("dig", "dig")],
    },
];

#[test]
fn every_call_goes_where_the_written_types_say() {
    let mut wrong = Vec::new();
    for case in CASES {
        let got = answers(case.code);
        for (callee, target) in case.calls {
            let found: Vec<&str> = got
                .iter()
                .filter(|(text, _)| text == callee)
                .map(|(_, target)| target.as_str())
                .collect();
            if !found.contains(target) {
                wrong.push(format!(
                    "{}: {callee} -> {found:?}, not {target:?}",
                    case.cause
                ));
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// Cargo finds some roots by itself. A file it does not find is read by name only: the import
/// names the function, whatever the call is called.
#[test]
fn a_renamed_import_hides_no_caller_in_any_file() {
    const CALLER: &str = "use garden::dig as spade; fn main() { spade(1); }";
    let found = ("spade", "dig");
    let by_name = ("dig", "outside-tree dig");
    let old = "[package]\nname = \"garden\"\nversion = \"0.1.0\"\n";
    let cases = [
        ("tests/it/main.rs", MANIFEST.to_string(), found),
        ("examples/it/main.rs", MANIFEST.to_string(), found),
        ("benches/it/main.rs", MANIFEST.to_string(), found),
        ("src/bin/it/main.rs", MANIFEST.to_string(), found),
        ("build.rs", MANIFEST.to_string(), found),
        (
            "gen/script.rs",
            format!("{MANIFEST}build = \"gen/script.rs\""),
            found,
        ),
        ("build.rs", format!("{MANIFEST}build = false"), by_name),
        (
            "tests/it/main.rs",
            format!("{MANIFEST}autotests = false"),
            by_name,
        ),
        (
            "tests/it/main.rs",
            format!("{old}[[test]]\nname = \"other\""),
            by_name,
        ),
        (
            "tests/it/main.rs",
            format!("{old}autotests = true\n[[test]]\nname = \"other\""),
            found,
        ),
        ("tests/it/deep/main.rs", MANIFEST.to_string(), by_name),
    ];
    let mut wrong = Vec::new();
    for (file, manifest, (written, target)) in cases {
        let library = ("src/lib.rs", "pub fn dig(n: u32) {} pub fn rake() {}");
        let got = answers_of(&manifest, &[library, (file, CALLER)]);
        if !got.contains(&(written.to_string(), target.to_string())) {
            wrong.push(format!("{file} {manifest}: {got:?}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// The library and the program both read `shared.rs`: two readings, one function.
#[test]
fn a_file_two_crates_share_has_one_answer() {
    let shared = "trait Grow { fn grow(&self); } impl Grow for Vec<u8> { fn grow(&self) {} }
fn f(all: Vec<u8>) { all.grow(); }";
    let root = "mod shared;";
    let files = [
        ("src/lib.rs", root),
        ("src/main.rs", root),
        ("src/shared.rs", shared),
    ];
    let got = answers_of(MANIFEST, &files);
    let found: Vec<&str> = got
        .iter()
        .filter(|(text, _)| text == "all.grow")
        .map(|(_, target)| target.as_str())
        .collect();
    assert_eq!(found, ["impl Grow for Vec<u8>.grow"]);
}

#[test]
fn an_implementation_names_the_method_it_stands_for() {
    let code = "trait Grow { fn grow(&self); }
impl Grow for Rose { fn grow(&self) {} }
impl PartialEq for Fern { fn eq(&self, _: &Self) -> bool { true } }";
    let files = BTreeMap::from([
        ("Cargo.toml".to_string(), MANIFEST.to_string()),
        ("src/lib.rs".to_string(), format!("{PLANTS}{code}")),
    ]);
    let out = RustProvider::new().collect(&snapshot(files)).unwrap();
    let overrides: Vec<(bool, Option<&str>)> = out
        .relations
        .iter()
        .filter(|relation| relation.kind == "overrides")
        .map(|relation| (relation.to.is_some(), relation.to_text.as_deref()))
        .collect();
    assert_eq!(overrides, [(true, None), (false, Some("PartialEq::eq"))]);
}
