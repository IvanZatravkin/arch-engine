//! How many files use an export, where the only use may be in a macro that was not read, or in a
//! path that names more than the function it calls.

use arch_engine_lang_rust::graph::rust::RustProvider;
use arch_engine_types::{Snapshot, graph::Provider};

use super::{run, to_engine_snapshot};

/// The number of users of `foo`, with `+` for a lower bound, what `src/user.rs` holds, what `src/a.rs` holds
/// and, if there is more, `src/b.rs`.
const USERS: &str = r#"
0+ | fn f() { own!(crate::a::foo); } | pub fn foo() {}
0+ | fn f() { json!({"x": crate::a::foo()}); } | pub fn foo() {}
0+ | fn f() { own!(super::a::foo); } | pub fn foo() {}
0+ | fn f() { own!(foo, crate::a::foo); } | pub fn foo() {}
0+ | fn f() { own!(crate::a::deep::foo); } | pub mod deep { pub fn foo() {} }
0+ | fn f() { own!(crate::a::foo); } | pub struct foo;
0+ | cfg_if! { if #[cfg(unix)] { use crate::a::{other, foo}; } } | pub fn foo() {}
0+ | cfg_if! { if #[cfg(unix)] { use crate::a::*; } } | pub fn foo() {}
0+ | cfg_if! { if #[cfg(unix)] { use crate::{b, a::{self, c}}; } } | pub fn foo() {}
0+ | cfg_if! { use crate::a::deep::*; } | pub mod deep { pub fn foo() {} }
0+ | macro_rules! call { ($name:ident) => { $crate::a::$name() } } | pub fn foo() {}
0+ | macro_rules! call { ($name:ident) => { crate::a::[<fo $name>]() } } | pub fn foo() {}
0+ | mod inner { own!(super::super::a::*); } | pub fn foo() {}
0+ | use crate::a::*; fn f() { own!(foo); } | pub fn foo() {}
0+ | use crate::a; fn f() { json!({"x": a::foo()}); } | pub fn foo() {}
0+ | | pub fn foo() {} macro_rules! any_file_may_call { () => { $crate::a::foo() } }
0+ | use crate::b::foo as Foo; fn f(_: Foo) {} | pub struct foo; | macro_rules! pass_on { ($m:ident $t:ident) => { pub use $m::$t; } } pass_on! { a foo }
1 | fn f(all: Vec<u8>) { all.iter().map(crate::a::foo); } | pub fn foo() {}
0+ | struct S; impl S { fn foo() {} } fn f(all: Vec<u8>) { all.iter().map(S::foo); } | pub fn foo() {}
1 | use crate::a::foo; fn f() { own!(foo); } | pub fn foo() {}
1 | use crate::a::foo; fn f() { json!({"x": foo()}); } | pub fn foo() {}
1 | fn f() { crate::a::foo::make(); } | pub struct foo; impl foo { pub fn make() {} }
1 | fn f(all: Vec<u8>) { all.iter().map(crate::a::foo::make); } | pub struct foo; impl foo { pub fn make() {} }
1 | fn f() { crate::a::foo::default(); } | #[derive(Default)] pub struct foo;
1 | fn f() { crate::a::foo::Red(1); } | pub enum foo { Red(u8) }
0+ | fn f() { serde_json::foo::make(); crate::b::make(); } | pub struct foo;
0 | | pub fn foo() {} fn f() { own!(foo); json!({"x": foo()}); }
0+ | fn f(s: S) { own!(foo); json!({"x": s.foo}); } | pub fn foo() {}
0+ | fn f() { json!({"x": serde_json::foo(), "y": Vec::<u8>::foo()}); } | pub fn foo() {}
0+ | struct S; fn f() { own!(crate::b::*, S::foo, u8::foo); } | pub fn foo() {}
0+ | fn f(_: std::io::foo) { std::io::foo::make(); } | pub struct foo;
"#;

fn count(user: &str, a: &str, b: &str) -> String {
    let manifest = "[package]\nname = \"garden\"\n[dependencies]\nserde_json = \"1\"\n";
    let lib = "macro_rules! own { ($($t:tt)*) => {}; } pub mod a; pub mod b; pub mod user;";
    let mut snapshot = Snapshot::default();
    for (file, text) in [
        ("Cargo.toml", manifest),
        ("src/lib.rs", lib),
        ("src/a.rs", a),
        ("src/b.rs", b),
        ("src/user.rs", user),
    ] {
        snapshot.files.insert(file.to_string(), text.to_string());
    }
    let engine_snapshot = to_engine_snapshot(&snapshot, &Default::default());
    let code = RustProvider::new().collect(&engine_snapshot).unwrap();
    let (_, out) = run(snapshot, vec![code]);
    let bound = "usingFiles for foo is a lower bound";
    let mut limits = out.limits.iter();
    let open = limits.any(|limit| limit.detail.starts_with(bound));
    let mut exports = out.entities.iter();
    let foo = exports.find(|found| found.name.as_deref() == Some("foo"));
    let count = &foo.unwrap().attrs.as_ref().unwrap()["usingFiles"];
    format!("{count}{}", if open { "+" } else { "" })
}

#[test]
fn a_count_is_exact_only_if_every_path_to_the_export_is_known() {
    let mut wrong = Vec::new();
    for case in USERS.trim().lines() {
        let parts: Vec<&str> = case.split(" |").collect();
        let b = parts.get(3).copied().unwrap_or_default();
        let got = count(parts[1], parts[2], b);
        if got != parts[0] {
            wrong.push(format!("{got} for {case}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}
