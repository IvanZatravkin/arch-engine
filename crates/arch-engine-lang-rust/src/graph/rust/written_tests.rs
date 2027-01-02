//! Which files the paths written in full link, and which of them lead nowhere. One case per cause.

use super::tests::snapshot;
use super::*;

const FILES: &[(&str, &str)] = &[
    (
        "Cargo.toml",
        "[package]\nname = \"garden\"\nversion = \"0.1.0\"\nedition = \"2021\"\n[dependencies]\nserde_json = \"1\"\n",
    ),
    ("src/lib.rs", "pub mod bed;\npub mod shed;\n"),
    (
        "src/bed.rs",
        "pub struct Rose;\nimpl Rose { pub fn new() {} }\npub fn dig() {}\npub enum Soil { Clay }\n",
    ),
];

struct Case {
    cause: &'static str,
    /// `src/shed.rs`, whose paths are read.
    code: &'static str,
    /// Files that the case adds or has otherwise.
    files: &'static [(&'static str, &'static str)],
    /// Line, path and target; `?` after a link that only an unread macro has.
    links: &'static [&'static str],
    /// Line and path.
    nowhere: &'static [&'static str],
}

const CASE: Case = Case {
    cause: "",
    code: "",
    files: &[],
    links: &[],
    nowhere: &[],
};

/// A module with one in its own file and one in another, and a crate of the repository.
const YARD: &[(&str, &str)] = &[
    (
        "Cargo.toml",
        "[package]\nname = \"garden\"\nversion = \"0.1.0\"\nedition = \"2021\"\n[dependencies]\nlamp-core = { path = \"lamp\" }\n",
    ),
    (
        "lamp/Cargo.toml",
        "[package]\nname = \"lamp-core\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
    ),
    ("lamp/src/lib.rs", "pub fn dig() {}\n"),
    (
        "src/lib.rs",
        "pub mod bed;\npub mod shed;\npub mod yard;\npub mod hub;\n",
    ),
    (
        "src/hub.rs",
        "pub use crate::yard as lamp_core;\npub use crate::yard::sub;\n",
    ),
    (
        "src/yard.rs",
        "pub mod sub { pub fn open() {} pub fn shut() {} }\npub mod gate;\n",
    ),
    ("src/yard/gate.rs", "pub fn open() {}\npub fn shut() {}\n"),
];

const CASES: &[Case] = &[
    Case {
        cause: "what follows a type is not judged",
        code: "fn f() { crate::bed::Rose::graft(); super::bed::Soil::Sand; self::super::bed::dig(); }",
        links: &[
            "1 crate::bed::Rose::graft -> src/bed.rs",
            "1 self::super::bed::dig -> src/bed.rs",
            "1 super::bed::Soil::Sand -> src/bed.rs",
        ],
        ..CASE
    },
    Case {
        cause: "a path with a known start and no end is named once, at its first place",
        code: "fn f() {\n crate::bed::weed();\n crate::gone::x(); }\nfn g() { crate::bed::weed(); garden::gone(); }",
        nowhere: &["2 crate::bed::weed", "3 crate::gone::x", "4 garden::gone"],
        ..CASE
    },
    Case {
        cause: "an unknown start says nothing",
        code: "fn f<T: Default>() { Vec::<u8>::new(); T::default(); nobody::x(); std::mem::gone(); serde_json::gone(); }",
        ..CASE
    },
    Case {
        cause: "code behind `cfg` keeps its links and misses nothing",
        code: "#[cfg(feature = \"x\")]\n/// Doc.\nfn f() { crate::bed::weed(); crate::gone::x(); }
fn g() { match 1 { #[cfg(unix)] 1 => crate::gone::y(), _ => crate::gone::x() } }",
        links: &["3 crate::bed::weed -> src/bed.rs"],
        nowhere: &["4 crate::gone::x"],
        ..CASE
    },
    Case {
        cause: "a module declared behind `cfg` misses nothing, read or not",
        code: "fn f() { crate::pond::fill(); crate::pond::drain(); crate::lake::sail(); }",
        files: &[
            (
                "src/lib.rs",
                "pub mod bed;\npub mod shed;\n#[cfg(unix)]\npub mod pond;\n#[cfg(unix)]\npub mod lake;\n",
            ),
            ("src/pond.rs", "pub fn fill() {}\n"),
        ],
        links: &[
            "1 crate::pond::drain -> src/pond.rs",
            "1 crate::pond::fill -> src/pond.rs",
        ],
        ..CASE
    },
    Case {
        cause: "a module with two forms under `cfg` has the names of both",
        code: "fn f() { crate::pot::Clay::make(); crate::pot::Iron::make(); }",
        files: &[(
            "src/lib.rs",
            "pub mod bed;\npub mod shed;\n#[cfg(a)]\npub mod pot { pub struct Clay; }\n#[cfg(not(a))]\npub mod pot { pub struct Iron; }\n",
        )],
        links: &[
            "1 crate::pot::Clay::make -> src/lib.rs",
            "1 crate::pot::Iron::make -> src/lib.rs",
        ],
        ..CASE
    },
    Case {
        cause: "the modules around see a private `use` and a private `*`",
        code: "fn f() { super::Rose::new(); super::dig(); }",
        files: &[(
            "src/lib.rs",
            "pub mod bed;\npub mod shed;\nuse bed::Rose;\nuse bed::*;\n",
        )],
        links: &[
            "1 super::Rose::new -> src/lib.rs",
            "1 super::dig -> src/lib.rs",
        ],
        ..CASE
    },
    Case {
        cause: "a `*` may bring the first name",
        code: "use super::*;\nfn f() { bed::dig(); }",
        links: &["2 bed::dig -> src/bed.rs"],
        ..CASE
    },
    Case {
        cause: "a `use` of the same file is the link, and one to a module inside it is another",
        code: "use crate::bed::{self, Rose};\nuse crate::yard;\nfn f() { Rose::new(); bed::dig(); yard::gate::open(); }",
        files: &[
            ("src/lib.rs", "pub mod bed;\npub mod shed;\npub mod yard;\n"),
            ("src/yard.rs", "pub mod gate;\n"),
            ("src/yard/gate.rs", "pub fn open() {}\n"),
        ],
        links: &["3 yard::gate::open -> src/yard/gate.rs"],
        ..CASE
    },
    Case {
        cause: "a visibility uses nothing",
        code: "pub(in crate::bed) fn f() {}",
        ..CASE
    },
    Case {
        cause: "functions of an `extern` block and of an included file are not missing",
        code: "fn f() { crate::bed::drip(); crate::made::pour(); }",
        files: &[
            ("src/lib.rs", "pub mod bed;\npub mod shed;\npub mod made;\n"),
            ("src/bed.rs", "extern \"C\" { pub fn drip(); }\n"),
            ("src/made.rs", "include!(\"pour.inc\");\n"),
        ],
        links: &[
            "1 crate::bed::drip -> src/bed.rs",
            "1 crate::made::pour -> src/made.rs",
        ],
        ..CASE
    },
    Case {
        cause: "`extern crate` gives a crate another name",
        code: "fn f() { plot::bed::dig(); crate::plot::bed::Rose::new(); crate::json::to(); }",
        files: &[(
            "src/lib.rs",
            "extern crate garden as plot;\nextern crate serde_json as json;\npub mod bed;\npub mod shed;\n",
        )],
        links: &[
            "1 crate::plot::bed::Rose::new -> src/bed.rs",
            "1 plot::bed::dig -> src/bed.rs",
        ],
        ..CASE
    },
    Case {
        cause: "a module inside a function is not in the module tree",
        code: "fn f() { mod inner { fn g() { super::weed(); self::x(); } } }",
        ..CASE
    },
    Case {
        cause: "an unread macro gives only links that are known, and a real one counts more",
        code: "macro_rules! own { ($($t:tt)*) => { $crate::bed::Soil::Clay }; }
fn f() { own!(crate::bed::dig(), crate::gone::x(), crate::bed::Rose::new());
 assert!(crate::bed::Rose::new() == 1); }",
        links: &[
            "1 crate::bed::Soil::Clay -> src/bed.rs ?",
            "2 crate::bed::dig -> src/bed.rs ?",
            "3 crate::bed::Rose::new -> src/bed.rs",
        ],
        ..CASE
    },
    Case {
        cause: "a path that the macro completes leads to no known module",
        code: "macro_rules! own { ($part:ident) => {
 crate::$part::dig(); super::$part::bed::dig(); use crate::bed::*; }; }",
        links: &["2 crate::bed -> src/bed.rs ?"],
        ..CASE
    },
    Case {
        cause: "a file of two crates is reported once, and misses only what both miss",
        code: "fn f() { crate::bed::dig(); crate::only(); crate::gone::x(); }",
        files: &[(
            "src/main.rs",
            "mod bed;\nmod shed;\nfn only() {}\nfn main() {}\n",
        )],
        links: &[
            "1 crate::bed::dig -> src/bed.rs",
            "1 crate::only -> src/main.rs",
        ],
        nowhere: &["1 crate::gone::x"],
    },
    Case {
        cause: "a path that starts at a declared module is judged like one from `crate`",
        code: "mod pot;\nfn f() { pot::dig(); pot::weed(); pot::lid::x(); }",
        files: &[("src/shed/pot.rs", "pub fn dig() {}\n")],
        links: &["2 pot::dig -> src/shed/pot.rs"],
        nowhere: &["2 pot::lid::x", "2 pot::weed"],
    },
    Case {
        cause: "a declared module may get a name from a macro, a file, a `*` or `cfg`",
        code: "mod made;\nmod poured;\nmod all;\n#[cfg(unix)]\nmod gated;
fn f() { made::x(); poured::x(); all::x(); gated::x(); }",
        files: &[
            ("src/shed/made.rs", "own! {}\n"),
            ("src/shed/poured.rs", "include!(\"pour.inc\");\n"),
            ("src/shed/all.rs", "pub use serde_json::*;\n"),
            ("src/shed/gated.rs", "pub fn y() {}\n"),
        ],
        links: &[
            "6 all::x -> src/shed/all.rs",
            "6 gated::x -> src/shed/gated.rs",
            "6 made::x -> src/shed/made.rs",
            "6 poured::x -> src/shed/poured.rs",
        ],
        ..CASE
    },
    Case {
        cause: "every module on the way counts for `cfg`",
        code: "fn f() { crate::gated::inside::weed(); crate::open::inside::weed(); }",
        files: &[
            (
                "src/lib.rs",
                "pub mod bed;\npub mod shed;\npub mod open;\n#[cfg(unix)]\npub mod gated;\n",
            ),
            ("src/gated.rs", "pub use crate::bed as inside;\n"),
            ("src/open.rs", "pub use crate::bed as inside;\n"),
        ],
        links: &["1 crate::gated::inside::weed -> src/bed.rs"],
        nowhere: &["1 crate::open::inside::weed"],
    },
    Case {
        cause: "a `*` is the link to the file that it brings the first name from",
        code: "use crate::yard::*;\nfn f() { sub::open(); gate::open(); }
mod inner { use super::*; fn g() { sub::shut(); } }",
        files: YARD,
        links: &["2 gate::open -> src/yard/gate.rs"],
        ..CASE
    },
    Case {
        cause: "a `*` that brings the first name from a third file is no link to its own",
        code: "use crate::hub::*;\nfn f() { sub::open(); }",
        files: YARD,
        links: &["2 sub::open -> src/yard.rs"],
        ..CASE
    },
    Case {
        cause: "a name in scope wins over a crate, and `::` means the crate",
        code: "use crate::bed as lamp_core;
fn f() { lamp_core::dig(); lamp_core::weed(); ::lamp_core::dig(); }
fn g() { use crate::yard as lamp_core; lamp_core::gate::open(); }
mod inner { use crate::hub::*; fn h() { lamp_core::gate::shut(); } }",
        files: YARD,
        links: &[
            "2 ::lamp_core::dig -> lamp/src/lib.rs",
            "3 lamp_core::gate::open -> src/yard/gate.rs",
            "4 lamp_core::gate::shut -> src/yard/gate.rs",
        ],
        ..CASE
    },
    Case {
        cause: "a path in an unread macro has the names of its block",
        code: "macro_rules! own { ($($t:tt)*) => {}; }
fn f() { own!(alias::gate::open()); }
fn g() { use crate::yard as alias; { own!(alias::gate::open()); } }",
        files: YARD,
        links: &["3 alias::gate::open -> src/yard/gate.rs ?"],
        ..CASE
    },
    Case {
        cause: "in an unread macro a missing item still links its module",
        code: "macro_rules! own { ($part:ident) => { crate::$part::x(); super::weed() }; }
fn f() { own!(crate::bed::weed(), crate::gone::weed()); }",
        links: &["2 crate::bed::weed -> src/bed.rs ?"],
        nowhere: &["1 super::weed"],
        ..CASE
    },
    Case {
        cause: "`self` and `super` in a `macro_rules!` body are modules of its caller, said once a file",
        code: "macro_rules! own { () => { $crate::bed::dig();
 super::bed::dig(); self::dig(); }; }
fn f() { own!(super::bed::dig()); }",
        links: &[
            "1 crate::bed::dig -> src/bed.rs ?",
            "3 super::bed::dig -> src/bed.rs ?",
        ],
        nowhere: &["2 super::bed::dig"],
        ..CASE
    },
    Case {
        cause: "a `*` may bring a module called like a library, and `::` means the library",
        code: "use crate::hub::*;
fn f() { core::sub::good(); ::core::sub::good(); std::mem::swap(); alloc::gone(); }
mod inner { fn g() { core::sub::good(); } }",
        files: &[
            (
                "src/lib.rs",
                "pub mod bed;\npub mod shed;\npub mod part;\npub mod hub;\n",
            ),
            ("src/part.rs", "pub mod sub;\n"),
            ("src/part/sub.rs", "pub fn good() {}\n"),
            ("src/hub.rs", "pub use crate::part as core;\n"),
        ],
        links: &["2 core::sub::good -> src/part/sub.rs"],
        ..CASE
    },
];

fn read(case: &Case) -> ProviderOutput {
    let shed = [("src/shed.rs", case.code)];
    let files = FILES.iter().chain(&shed).chain(case.files);
    let files = files.map(|(file, text)| (file.to_string(), text.to_string()));
    RustProvider::new()
        .collect(&snapshot(files.collect()))
        .unwrap()
}

fn links(out: &ProviderOutput) -> Vec<String> {
    let links = out
        .relations
        .iter()
        .filter(|link| link.kind == "path-uses" && link.location.file == "src/shed.rs");
    let mut found: Vec<String> = links
        .map(|link| {
            let attrs = link.attrs.as_ref().unwrap();
            let text = |key: &str| attrs[key].as_str().unwrap_or_default().to_string();
            let unread = match (link.certainty.as_str(), text("inferredFrom").as_str()) {
                ("inferred", "macro") => " ?",
                _ => "",
            };
            let (line, path, target) = (link.location.line, text("specifier"), text("targetFile"));
            format!("{line} {path} -> {target}{unread}")
        })
        .collect();
    found.sort();
    found
}

fn nowhere(out: &ProviderOutput) -> Vec<String> {
    let limits = out.limits.iter().filter_map(|limit| {
        let path = limit.detail.strip_prefix("cannot resolve path \"")?;
        let (path, _) = path.split_once('"')?;
        Some(format!("{} {path}", limit.location.as_ref()?.line))
    });
    let mut found: Vec<String> = limits.collect();
    found.sort();
    found
}

#[test]
fn paths_written_in_full_link_files_or_are_named() {
    let mut wrong = Vec::new();
    for case in CASES {
        let out = read(case);
        let got = (links(&out), nowhere(&out));
        if got.0 != case.links || got.1 != case.nowhere {
            wrong.push(format!("{}\n  {:?}\n  {:?}", case.cause, got.0, got.1));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// Questions about declarations or sites are complete without the path.
#[test]
fn a_path_that_leads_nowhere_limits_only_questions_about_imports() {
    let out = read(&Case {
        code: "fn f() { crate::bed::weed(); }",
        ..CASE
    });
    let at = out
        .limits
        .iter()
        .position(|limit| limit.kind == "unresolved-use")
        .unwrap();
    assert_eq!(out.limit_families[&at], ["imports"]);
    assert_eq!(
        out.limits[at].detail,
        "cannot resolve path \"crate::bed::weed\" from src/shed.rs (weed is not a known module or item)"
    );
}
