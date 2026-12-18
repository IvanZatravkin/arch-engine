import path from "node:path";

import { beforeAll, describe, expect, it } from "@jest/globals";

import { type QueryContext, type SourceTreeFacts } from "../querying";
import { collectDirectories, sourceModuleFact } from "../querying/source-tree";
import { loadParser } from "../engine/navigation.fixture";
import { addRustCargo } from "../engine/normalise-rust";
import { normaliseSourceTree } from "../engine/normalise-source-tree";
import { Query } from "../engine/query";
import { Store } from "../engine/store";
import { SnapshotFileSystem, snapshotFromFiles } from "../snapshot";

import { buildRustCargoFacts } from "./cargo";
import { moduleAst } from "./facts";
import { loadRustModules, type RustModule } from "./modules";
import type { RustParser } from "./syntax";
import { resolveRustUses } from "./uses";

let parser: RustParser;

beforeAll(async () => {
  parser = await loadParser();
});

const collectInlineEngine = (files: Readonly<Record<string, string>>, inlineUsePaths: boolean) => {
  const snapshot = snapshotFromFiles(files);
  const fs = new SnapshotFileSystem(snapshot);
  const cargo = buildRustCargoFacts(fs)!;
  const sourceModules = fs.listFiles()
    .filter((filePath) => filePath.endsWith(".rs"))
    .map((filePath) => ({ filePath, kind: "production" as const }));
  const context: QueryContext = {
    files: fs,
    layers: [],
    project: undefined,
    rootDirectory: fs.root,
    sourceModules,
    sourceRoots: ["."],
  };
  const loaded = loadRustModules(context, parser, cargo.crates, () => {});
  const byFile = new Map<string, RustModule[]>();
  for (const mod of loaded) byFile.set(mod.filePath, [...(byFile.get(mod.filePath) ?? []), mod]);
  const modules = [...byFile.values()].map((group) => {
    const first = group[0]!;
    return sourceModuleFact(context, { filePath: first.filePath, kind: first.kind }, path.join(fs.root, first.filePath),
      moduleAst(first.tree, first.filePath), { allReachableViaCfgTest: group.every((m) => m.allReachableViaCfgTest) });
  });
  const useLimits: { file: string; line: number; detail: string }[] = [];
  const { edges: consumers, useSites: rustUses } = resolveRustUses(loaded, useLimits, cargo.dependencies, cargo.crates, false, inlineUsePaths);
  const tree: SourceTreeFacts = {
    classes: [], consumers, declarations: modules.flatMap(({ ast }) => ast.declarations),
    directories: collectDirectories(context, modules), exports: [], inheritance: [],
    modules, objectMaps: [], rustUses,
  };
  const output = addRustCargo(normaliseSourceTree("rust", tree), cargo, true);
  const store = new Store([output], fs.provenance);
  return { query: new Query(store), rustUses, useLimits };
};

describe("Delta (d): opt-in inline qualified Rust paths", () => {
  const fixture = {
    "Cargo.toml": "[workspace]\nmembers = [\"crates/core_pkg\", \"crates/app_pkg\"]\n",
    "crates/core_pkg/Cargo.toml": "[package]\nname = \"core_pkg\"\nversion = \"0.1.0\"\n[dependencies]\nserde = \"1\"\n",
    "crates/core_pkg/src/lib.rs": [
      "pub mod items;",
      "pub mod macros;",
      "pub use items::Widget as ReexportedWidget;",
      "pub trait Tr { type Assoc; }",
    ].join("\n"),
    "crates/core_pkg/src/items.rs": [
      "pub struct Widget;",
      "impl Widget { pub const K: u8 = 1; pub fn build() -> Self { Self } }",
      "pub enum Kind { A }",
      "impl Kind { pub fn make() -> Self { Self::A } }",
      "pub struct Holder<T>(T);",
      "impl<T> Holder<T> { pub fn wrap() {} }",
    ].join("\n"),
    "crates/core_pkg/src/macros.rs": "#[macro_export]\nmacro_rules! mk { ($x:expr) => { $x }; }\n",
    "crates/app_pkg/Cargo.toml": [
      "[package]\nname = \"app_pkg\"\nversion = \"0.1.0\"",
      "[dependencies]\ncore_pkg = { path = \"../core_pkg\" }\nserde = \"1\"",
    ].join("\n"),
    "crates/app_pkg/src/lib.rs": [
      "use crate::ignored::UseItem;",
      "pub mod ignored;",
      "pub fn top_fn() {}",
      "#[my_attr(crate::ignored::InAttr)]",
      "pub fn entry() {",
      "  let _ = core_pkg::items::Widget::build();",
      "  let _ = core_pkg::items::Widget::K;",
      "  let _ = core_pkg::items::Kind::make();",
      "  let _ = core_pkg::ReexportedWidget::build();",
      "  let _ = core_pkg::items::Holder::<crate::ignored::UseItem>::wrap();",
      "  let _ = Vec::<self::ignored::UseItem>::new();",
      "  let _ = ::serde::de::IgnoredAny;",
      "  let _ = core_pkg::mk!(crate::ignored::InTokens);",
      "  let _ = Self::entry();",
      "}",
      "mod imp { pub fn inner() { super::top_fn(); } }",
      "#[cfg(test)] mod tests { fn t() { crate::top_fn(); } }",
    ].join("\n"),
    "crates/app_pkg/src/ignored.rs": "pub struct UseItem;\n",
    "crates/app_pkg/tests/it.rs": "fn test_it() { let _ = core_pkg::items::Widget::build(); }",
  };

  it("emits zero inlinePath sites by default when inlineUsePaths is false", () => {
    const { query, rustUses } = collectInlineEngine(fixture, false);
    expect(rustUses.some(({ inlinePath }) => inlinePath === true)).toBe(false);
    expect(query.files("crates/app_pkg/src/lib.rs").sites({ kind: "use" }).where({ attrs: { inlinePath: true } }).all().items).toEqual([]);
    expect(query.files("crates/app_pkg/tests/it.rs").sites({ kind: "use" }).all().items).toEqual([]);
  });

  it("collects inline paths across src and tests without false checkEnumSuffix or token_tree errors", () => {
    const { query, useLimits } = collectInlineEngine(fixture, true);
    expect(useLimits).toEqual([]);

    const libInline = query.files("crates/app_pkg/src/lib.rs").sites({ kind: "use" }).where({ attrs: { inlinePath: true } }).all().items;
    expect(libInline.map(({ attrs, location, text }) => [location.line, text, attrs?.resolution, attrs?.targetFile, attrs?.inCfgTest])).toEqual([
      [6, "core_pkg::items::Widget::build", "local", "crates/core_pkg/src/items.rs", false],
      [7, "core_pkg::items::Widget::K", "local", "crates/core_pkg/src/items.rs", false],
      [8, "core_pkg::items::Kind::make", "local", "crates/core_pkg/src/items.rs", false],
      [9, "core_pkg::ReexportedWidget::build", "local", "crates/core_pkg/src/lib.rs", false],
      [10, "core_pkg::items::Holder::wrap", "local", "crates/core_pkg/src/items.rs", false],
      [10, "crate::ignored::UseItem", "local", "crates/app_pkg/src/ignored.rs", false],
      [11, "self::ignored::UseItem", "local", "crates/app_pkg/src/ignored.rs", false],
      [12, "::serde::de::IgnoredAny", "external", undefined, false],
      [13, "core_pkg::mk", "local", "crates/core_pkg/src/lib.rs", false],
      [16, "super::top_fn", "local", "crates/app_pkg/src/lib.rs", false],
      [17, "crate::top_fn", "local", "crates/app_pkg/src/lib.rs", true],
    ]);

    const externalSite = libInline.find(({ text }) => text === "::serde::de::IgnoredAny");
    expect(externalSite?.attrs).toMatchObject({ crateName: "serde", external: true, inlinePath: true, resolution: "external" });

    // Integration test inline path resolves across workspace crates and produces an imports edge.
    const itImports = query.files("crates/app_pkg/tests/it.rs").imports().all().items.map(({ location }) => location.file);
    expect(itImports).toEqual(["crates/core_pkg/src/items.rs"]);
  });

  it("deduplicates (targetPath, inCfgTest, line) and resolves Trait::AssocType", () => {
    const { query, useLimits } = collectInlineEngine({
      "Cargo.toml": "[package]\nname = \"dedup_pkg\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": [
        "pub trait Tr { type Assoc; }",
        "pub mod sub;",
      ].join("\n"),
      "src/sub.rs": [
        "fn f<T: crate::Tr<Assoc = ()>>() {",
        "  let _ = (crate::Tr::Assoc, crate::Tr::Assoc);",
        "}",
      ].join("\n"),
    }, true);
    expect(useLimits).toEqual([]);
    const sites = query.files("src/sub.rs").sites({ kind: "use" }).where({ attrs: { inlinePath: true } }).all().items;
    expect(sites.map(({ location, text }) => [location.line, text])).toEqual([
      [1, "crate::Tr"],
      [2, "crate::Tr::Assoc"],
    ]);
  });

  it("resolves multi-hop (4-hop) pub use re-export chains to a fixpoint", () => {
    const { query, useLimits } = collectInlineEngine({
      "Cargo.toml": "[package]\nname = \"chain_pkg\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": "pub mod tier1;\npub mod tier2;\npub mod tier3;\npub mod consumer;\n",
      "src/tier1/mod.rs": "pub mod leaf;\npub use leaf::LeafItem;\n",
      "src/tier1/leaf.rs": "pub struct LeafItem;\n",
      "src/tier2/mod.rs": "pub use crate::tier1::LeafItem;\n",
      "src/tier3.rs": "pub use crate::tier2::LeafItem;\n",
      "src/consumer.rs": "use crate::tier3::LeafItem;\nfn take(_: LeafItem) {}\n",
    }, false);
    expect(useLimits).toEqual([]);
    const useSite = query.files("src/consumer.rs").sites({ kind: "use" }).one();
    expect(useSite.attrs).toMatchObject({ resolution: "local", targetFile: "src/tier3.rs" });
    expect(query.files("src/consumer.rs").imports().all().items.map(({ location }) => location.file)).toEqual(["src/tier3.rs"]);
  });
});
