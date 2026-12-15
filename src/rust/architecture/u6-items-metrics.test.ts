import { beforeAll, describe, expect, it } from "@jest/globals";

import { openEngine, rust } from "../../engine";
import { normaliseSourceTree } from "../../engine/normalise-source-tree";
import { addRustArchitecture } from "../../engine/normalise-rust-architecture";
import { contextFor } from "../../engine/provider";
import { loadParser } from "../../engine/navigation.fixture";
import { SnapshotFileSystem, snapshotFromFiles } from "../../snapshot";
import { createRustSourceTreeQuery } from "../index";
import { cachedRustParser, type RustParser } from "../syntax";
import { collectRustArchitectureFacts } from "./facts";

let parser: RustParser;

beforeAll(async () => {
  parser = await loadParser();
});

const openRust = (files: Readonly<Record<string, string>>) =>
  openEngine(snapshotFromFiles(files), { cache: false, providers: [rust({ parser, parserKey: "u6-items-metrics" })] });

describe("Rust item visibility, docs, crate roots, and lint attributes", () => {
  it("records exact visibility, exported flag, doc markers, and doc(hidden)", () => {
    const engine = openRust({
      "src/lib.rs": [
        "//! Crate root inner line doc",
        "/*! Extra inner block doc */",
        "#![forbid(unsafe_code)]",
        "#![deny(missing_docs, clippy::all)]",
        "pub mod a;",
        "pub(crate) mod b;",
        "/// Outer line doc",
        "pub struct PubStruct;",
        "/** Outer block doc */",
        "pub(crate) enum CrateEnum { A }",
        "#[doc = \"Attr doc\"]",
        "pub(super) union SuperUnion { x: u8 }",
        "//// Four slashes are not doc",
        "pub(self) trait SelfTrait {}",
        "/*** Triple star block is not doc */",
        "pub(in crate::a) type PathType = u8;",
        "#[doc(hidden)]",
        "pub const HIDDEN_CONST: u8 = 1;",
        "#[warn(dead_code)]",
        "static PRIV_STATIC: u8 = 2;",
      ].join("\n"),
      "src/a.rs": [
        "#![doc = \"Module doc attr\"]",
        "#[doc(hidden)]",
        "pub fn hidden_fn() {}",
      ].join("\n"),
      "src/b.rs": "#![doc(hidden)]\npub fn plain() {}",
    });

    const libDecls = engine.query().files("src/lib.rs").declarations().all().items;
    const byName = new Map(libDecls.map((d) => [d.name!, d]));

    expect([byName.get("PubStruct")?.exported, byName.get("PubStruct")?.attrs?.visibility]).toEqual([true, "pub"]);
    expect([byName.get("CrateEnum")?.exported, byName.get("CrateEnum")?.attrs?.visibility]).toEqual([false, "pub(crate)"]);
    expect([byName.get("SuperUnion")?.exported, byName.get("SuperUnion")?.attrs?.visibility]).toEqual([false, "pub(super)"]);
    expect([byName.get("SelfTrait")?.exported, byName.get("SelfTrait")?.attrs?.visibility]).toEqual([false, "pub(self)"]);
    expect([byName.get("PathType")?.exported, byName.get("PathType")?.attrs?.visibility]).toEqual([false, "pub(in crate::a)"]);
    expect([byName.get("PRIV_STATIC")?.exported, byName.get("PRIV_STATIC")?.attrs?.visibility]).toEqual([false, "private"]);
    expect(byName.get("b")?.attrs?.visibility).toBe("pub(crate)");

    expect(byName.get("PubStruct")?.attrs?.hasDoc).toBe(true);
    expect(byName.get("CrateEnum")?.attrs?.hasDoc).toBe(true);
    expect(byName.get("SuperUnion")?.attrs?.hasDoc).toBe(true);
    expect(byName.get("SelfTrait")?.attrs?.hasDoc).toBe(false);
    expect(byName.get("PathType")?.attrs?.hasDoc).toBe(false);
    expect(byName.get("HIDDEN_CONST")?.attrs).toMatchObject({ docHidden: true, hasDoc: false });

    const libMod = engine.query().files("src/lib.rs").one();
    const aMod = engine.query().files("src/a.rs").one();
    const bMod = engine.query().files("src/b.rs").one();
    expect(libMod.attrs).toMatchObject({ crateRootKind: "lib", hasDoc: true, isCrateRoot: true });
    expect(aMod.attrs).toMatchObject({ hasDoc: true, isCrateRoot: false });
    expect(bMod.attrs).toMatchObject({ docHidden: true, hasDoc: false, isCrateRoot: false });

    const lints = engine.query().files("src/lib.rs").sites({ kind: "lint-attribute" }).all().items;
    expect(lints.map(({ attrs }) => [attrs?.attributeKind, attrs?.lintName, attrs?.inner, attrs?.lintNames])).toEqual([
      ["forbid", "unsafe_code", true, ["unsafe_code"]],
      ["deny", "missing_docs", true, ["missing_docs", "clippy::all"]],
      ["deny", "clippy::all", true, ["missing_docs", "clippy::all"]],
      ["warn", "dead_code", false, ["dead_code"]],
    ]);
    expect(lints[0]?.attrs?.attributeSpan).toEqual({ column: 1, endColumn: 24, endLine: 3, file: "src/lib.rs", line: 3 });
    expect(lints[1]?.attrs?.attributeSpan).toEqual({ column: 1, endColumn: 36, endLine: 4, file: "src/lib.rs", line: 4 });
  });

  it("tracks crateRootKind, cfg-distinct namespace targetFile, barrel metrics, prodLineCount, and use-after-item", () => {
    const engine = openRust({
      "Cargo.toml": "[package]\nname = \"metrics_pkg\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": [
        "pub mod barrel;",
        "pub mod impure;",
        "pub mod metrics;",
        "pub mod only_cfg_test;",
        "#[cfg(unix)] #[path = \"plat_unix.rs\"] mod plat;",
        "#[cfg(windows)] #[path = \"plat_win.rs\"] mod plat;",
        "mod inline_box { pub fn inner() {} }",
      ].join("\n"),
      "src/bin/tool.rs": "fn main() {}",
      "src/barrel.rs": "pub mod leaf;\npub use leaf::Alpha;",
      "src/leaf.rs": "pub struct Alpha;\npub struct Beta;",
      "src/impure.rs": [
        "pub use crate::leaf::Alpha;",
        "pub fn extra() {}",
      ].join("\n"),
      "src/metrics.rs": [
        "// comment",
        "",
        "/* block",
        "   comment */",
        "pub fn prod_a() { let _x = 1; } // inline note",
        "pub fn prod_b() {} #[test] fn inline_t() {}",
        "#[test]",
        "fn standalone_test() { let _y = 2; }",
        "#[cfg(test)]",
        "mod t_mod { fn h() {} }",
      ].join("\n"),
      "src/only_cfg_test.rs": "#![cfg(test)]\n\nfn only_test() {}",
      "src/plat_unix.rs": "use crate::leaf::Alpha;\nfn item_first() {}\nuse crate::leaf::Beta;",
      "src/plat_win.rs": "use crate::leaf::Alpha;\nfn item_only() {}\n#[cfg(test)] use crate::leaf::Beta;",
    });

    expect(engine.query().files("src/bin/tool.rs").one().attrs).toMatchObject({ crateRootKind: "bin", isCrateRoot: true });
    expect(engine.query().files("src/barrel.rs").one().attrs).toMatchObject({
      declaresModules: true,
      hasUseAfterItem: false,
      passThrough: true,
    });
    expect(engine.query().files("src/barrel.rs").one().attrs?.impureBarrelLine).toBeUndefined();
    expect(engine.query().files("src/impure.rs").one().attrs).toMatchObject({
      declaresModules: false,
      impureBarrelLine: 2,
      passThrough: false,
    });
    expect(engine.query().files("src/metrics.rs").one().attrs).toMatchObject({
      lineCount: 10,
      prodCodeLineCount: 2,
      prodLineCount: 3,
    });
    expect(engine.query().files("src/metrics.rs").one().attrs?.rawProdLineCount).toBeUndefined();
    expect(engine.query().files("src/only_cfg_test.rs").one().attrs).toMatchObject({
      declaresModules: false,
      lineCount: 3,
      prodCodeLineCount: 0,
      prodLineCount: 0,
    });
    expect(engine.query().files("src/plat_unix.rs").one().attrs).toMatchObject({
      firstUseAfterItemLine: 3,
      hasUseAfterItem: true,
    });
    expect(engine.query().files("src/plat_win.rs").one().attrs?.hasUseAfterItem).toBe(false);

    const platDecls = engine.query().files("src/lib.rs").declarations({ kind: "namespace", name: "plat" }).all().items;
    expect(platDecls.map(({ attrs }) => [attrs?.inline, attrs?.targetFile])).toEqual([
      [false, "src/plat_unix.rs"],
      [false, "src/plat_win.rs"],
    ]);
    const inlineMod = engine.query().files("src/lib.rs").declarations({ kind: "namespace", name: "inline_box" }).one();
    expect([inlineMod.attrs?.inline, inlineMod.attrs?.targetFile]).toEqual([true, undefined]);
  });

  it("computes opt-in rawProdLineCount matching syn top-level #[cfg(test)] mod exclusion", () => {
    const files = {
      "src/lib.rs": "pub mod metrics;\npub mod only_cfg_test;\npub mod docs_and_nested;",
      "src/metrics.rs": [
        "// comment",
        "",
        "/* block",
        "   comment */",
        "pub fn prod_a() { let _x = 1; } // inline note",
        "pub fn prod_b() {} #[test] fn inline_t() {}",
        "#[test]",
        "fn standalone_test() { let _y = 2; }",
        "#[cfg(test)]",
        "mod t_mod { fn h() {} }",
      ].join("\n"),
      "src/only_cfg_test.rs": "#![cfg(test)]\n\nfn only_test() {}",
      "src/docs_and_nested.rs": [
        "// plain comment before test mod",
        "/// doc on test mod",
        "#[cfg(test)]",
        "mod top_tests {",
        "  fn helper() {}",
        "}",
        "pub mod outer {",
        "  #[cfg(test)]",
        "  mod inner_tests { fn inner_h() {} }",
        "}",
        "pub fn live() {}",
      ].join("\n"),
    };
    const snapshot = new SnapshotFileSystem(snapshotFromFiles(files));
    const sourceModules = Object.keys(files).map((filePath) => ({ filePath, kind: "production" as const }));
    const context = contextFor(snapshot, sourceModules, undefined);
    const cached = cachedRustParser(parser);
    const sourceTree = createRustSourceTreeQuery(cached).collect(context)[0]!;
    const facts = collectRustArchitectureFacts(cached, context, { rawProdLineCount: true });
    const output = addRustArchitecture(normaliseSourceTree("rust", sourceTree), facts, sourceTree);
    const byFile = new Map(output.entities.filter(({ kind }) => kind === "module").map((mod) => [mod.location.file, mod.attrs]));

    expect(byFile.get("src/metrics.rs")).toMatchObject({ lineCount: 10, prodCodeLineCount: 2, prodLineCount: 3, rawProdLineCount: 8 });
    expect(byFile.get("src/only_cfg_test.rs")).toMatchObject({ lineCount: 3, prodCodeLineCount: 0, prodLineCount: 0, rawProdLineCount: 3 });
    expect(byFile.get("src/docs_and_nested.rs")).toMatchObject({ lineCount: 11, rawProdLineCount: 6 });
  });

  it("owns impl items under implementation declarations and keeps them unexported", () => {
    const engine = openRust({
      "src/lib.rs": [
        "pub struct Widget;",
        "pub const TOP_CONST: u8 = 1;",
        "pub trait Api { fn req(&self); }",
        "impl Widget {",
        "  pub const MAX: usize = 4;",
        "  pub type Alias = u8;",
        "  pub fn new() -> Self { Self }",
        "  fn priv_helper(&self) {}",
        "}",
        "impl Widget {",
        "  pub fn second_impl(&self) {}",
        "}",
        "impl Api for Widget {",
        "  fn req(&self) {}",
        "}",
        "pub mod nested {",
        "  pub struct Inner;",
        "  impl Inner { pub fn inner_method(&self) {} }",
        "  pub fn mod_pub() {}",
        "}",
        "pub fn top_fn() {",
        "  struct Local;",
        "  impl Local { pub fn local_impl_fn() {} }",
        "}",
      ].join("\n"),
    });

    const libMod = engine.query().files("src/lib.rs").one();
    const decls = engine.query().files("src/lib.rs").declarations().all().items;
    const byName = new Map(decls.map((decl) => [decl.name!, decl]));
    const impls = decls.filter(({ subkind }) => subkind === "implementation");

    expect(impls.map(({ name }) => name)).toEqual(["impl Widget", "impl Widget", "impl Api for Widget", "impl Inner", "impl Local"]);
    expect(impls.every((decl) => !decl.exported && decl.attrs?.visibility === "private")).toBe(true);
    expect(new Set(impls.map(({ id }) => id)).size).toBe(5);

    for (const implMember of ["MAX", "Alias", "new", "second_impl", "inner_method", "local_impl_fn"]) {
      const decl = byName.get(implMember)!;
      expect([implMember, decl.exported, decl.attrs?.visibility]).toEqual([implMember, false, "pub"]);
    }
    expect([byName.get("priv_helper")?.exported, byName.get("priv_helper")?.attrs?.visibility]).toEqual([false, "private"]);

    const exportedNames = engine.query().files("src/lib.rs").declarations({ exported: true }).all().items.map(({ name }) => name);
    expect(exportedNames).toEqual(["Widget", "TOP_CONST", "Api", "nested", "Inner", "mod_pub", "top_fn"]);

    const contains = engine.graph.relations(["contains"]);
    const directChildrenOf = (ownerId: string) =>
      new Set(contains.filter(({ from }) => from === ownerId).map(({ to }) => decls.find(({ id }) => id === to)?.name).filter(Boolean));
    expect(directChildrenOf(libMod.id)).toEqual(new Set(["Widget", "TOP_CONST", "Api", "impl Widget", "impl Api for Widget", "nested", "top_fn"]));
    expect(directChildrenOf(impls[0]!.id)).toEqual(new Set(["MAX", "Alias", "new", "priv_helper"]));
    expect(directChildrenOf(impls[1]!.id)).toEqual(new Set(["second_impl"]));
    expect(directChildrenOf(byName.get("nested")!.id)).toEqual(new Set(["Inner", "impl Inner", "mod_pub"]));
    expect(directChildrenOf(impls[3]!.id)).toEqual(new Set(["inner_method"]));
  });
});
