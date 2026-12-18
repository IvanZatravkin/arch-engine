import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { beforeAll, describe, expect, it } from "@jest/globals";
import { Language, Parser } from "web-tree-sitter";

import { openEngine, rust } from "../engine";
import { collectFactCatalog, createCodebaseModel, type QueryContext } from "../querying";
import { SnapshotFileSystem, captureDirectory, createSnapshot, snapshotFromFiles } from "../snapshot";

import { collectRustArchitectureFacts } from "./architecture";
import { buildRustCargoFacts } from "./cargo";
import { collectRustCrateTree, collectRustParseLimits, createRustSourceTreeQuery, rustParserWasmPath } from "./index";
import { loadRustModules, resolveRustUses } from "./modules";
import type { RustParser } from "./syntax";

let parser: Parser;

beforeAll(async () => {
  await Parser.init();
  parser = new Parser();
  parser.setLanguage(await Language.load(fs.readFileSync(rustParserWasmPath())));
});

const withRustFixture = <T>(files: Readonly<Record<string, string>>, inspect: (context: QueryContext) => T): T => {
  const rootDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "architecture-rust-hardening-"));
  try {
    for (const [filePath, source] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(rootDirectory, filePath)), { recursive: true });
      fs.writeFileSync(path.join(rootDirectory, filePath), source);
    }
    const snapshot = new SnapshotFileSystem(captureDirectory(rootDirectory, "fixture", { capture: () => true }));
    return inspect({
      files: snapshot, layers: [{ name: "source", root: path.join(snapshot.root, "src") }], project: undefined,
      rootDirectory: snapshot.root,
      sourceModules: Object.keys(files).sort().map((filePath) => ({ filePath, kind: "production" })),
      sourceRoots: ["."],
    });
  } finally {
    fs.rmSync(rootDirectory, { force: true, recursive: true });
  }
};

const treeModel = (context: QueryContext) => createCodebaseModel(collectFactCatalog(context, [createRustSourceTreeQuery(parser)]));

describe("Rust hardening regressions", () => {
  it("resolves standalone path dependencies across captured package manifests", () => {
    withRustFixture({
      "a/Cargo.toml": "[package]\nname = 'a'\nversion = '0.1.0'\n[dependencies]\nb = { path = '../b' }\n",
      "a/src/lib.rs": "pub use b::exposed;",
      "b/Cargo.toml": "[package]\nname = 'b'\nversion = '0.1.0'\n",
      "b/src/lib.rs": "pub fn exposed() {}",
    }, (context) => {
      const facts = buildRustCargoFacts(context.files)!;
      expect(facts.dependencies.map(({ from, to, alias }) => [from, to, alias])).toEqual([["a", "b", "b"]]);
      expect(facts.limits).toEqual([]);
    });
  });

  it("reports a known standalone path dependency whose manifest text was not captured", () => {
    const files = new SnapshotFileSystem(createSnapshot({
      files: { "a/Cargo.toml": "[package]\nname = 'a'\nversion = '0.1.0'\n[dependencies]\nb = { path = '../b' }\n" },
      label: "missing-path-manifest", source: "memory",
      uncaptured: [{ kind: "file", path: "b/Cargo.toml", reason: "too-large" }],
    }));
    const facts = buildRustCargoFacts(files)!;
    expect(facts.limits).toContainEqual(expect.objectContaining({
      file: "a/Cargo.toml", kind: "not-collected", detail: expect.stringContaining("b/Cargo.toml is present"),
    }));
  });

  it("resolves a path attribute relative to an inline module's effective directory", () => {
    withRustFixture({
      "src/lib.rs": "pub mod parent;",
      "src/parent.rs": "pub mod inline { #[path = \"custom.rs\"] pub mod adjusted; pub use adjusted::found; }",
      "src/parent/inline/custom.rs": "pub fn found() {}",
    }, (context) => {
      const model = treeModel(context);
      expect(model.moduleEdges.toArray().map(({ consumer, target }) => [consumer, target]))
        .toContainEqual(["src/parent.rs", "src/parent/inline/custom.rs"]);
      expect(model.declarations.toArray().map(({ name }) => name)).toContain("found");
    });
  });

  it("resolves a non-inline path attribute relative to the declaring source file", () => {
    withRustFixture({
      "src/lib.rs": "pub mod parent;",
      "src/parent.rs": "#[path = \"custom.rs\"] pub mod adjusted; pub use adjusted::found;",
      "src/custom.rs": "pub fn found() {}",
    }, (context) => {
      const model = treeModel(context);
      expect(model.moduleEdges.toArray().map(({ consumer, target }) => [consumer, target]))
        .toContainEqual(["src/parent.rs", "src/custom.rs"]);
      expect(model.declarations.toArray().map(({ name }) => name)).toContain("found");
    });
  });

  it("resolves block-local aliases within each function scope", () => {
    withRustFixture({
      "src/lib.rs": [
        "pub mod red;", "pub mod blue;",
        "pub fn first() { use crate::red as shared; { use shared::r; } }",
        "pub fn second() { use crate::blue as shared; { use shared::b; } }",
      ].join("\n"),
      "src/red.rs": "pub fn r() {}", "src/blue.rs": "pub fn b() {}",
    }, (context) => {
      const edges = treeModel(context).moduleEdges.toArray();
      expect(edges.filter(({ consumer }) => consumer === "src/lib.rs").map(({ specifier, target }) => [specifier, target]))
        .toEqual(expect.arrayContaining([
          ["crate::red", "src/red.rs"], ["shared::r", "src/red.rs"],
          ["crate::blue", "src/blue.rs"], ["shared::b", "src/blue.rs"],
        ]));
    });
  });

  it("deletes every real web-tree-sitter parse tree across repeated multi-pass Rust runs", () => {
    let parsed = 0;
    let deleted = 0;
    const countedParser = {
      parse(source: string) {
        const tree = parser.parse(source);
        if (tree === null) return null;
        parsed += 1;
        const origDelete = tree.delete.bind(tree);
        return { get rootNode() { return tree.rootNode; }, delete() { deleted += 1; origDelete(); } };
      },
    };
    const files: Record<string, string> = { "Cargo.toml": "[package]\nname = \"many\"\nversion = \"0.1.0\"\n" };
    const mods = Array.from({ length: 150 }, (_, i) => {
      files[`src/m${i}.rs`] = `pub fn f${i}() -> usize { ${i} }`;
      return `pub mod m${i};`;
    });
    files["src/lib.rs"] = mods.join("\n");
    const snap = snapshotFromFiles(files);
    const fsView = new SnapshotFileSystem(snap);
    const ctx: QueryContext = {
      files: fsView, layers: [], project: undefined, rootDirectory: fsView.root,
      sourceModules: Object.keys(files).filter((f) => f.endsWith(".rs")).map((filePath) => ({ filePath, kind: "production" })),
      sourceRoots: ["."],
    };
    for (let round = 0; round < 6; round += 1) {
      const engine = openEngine(snap, { cache: false, providers: [rust({ parser: countedParser })] });
      expect(engine.query().files("src/lib.rs").one().location.file).toBe("src/lib.rs");
      collectRustArchitectureFacts(countedParser, ctx);
      collectRustParseLimits(countedParser, ctx);
    }
    expect(parsed).toBeGreaterThan(2500);
    expect(deleted).toBe(parsed);
  });

  it("surfaces diagnosticError or reportModuleLimit when createRustSourceTreeQuery receives a null-returning parser", () => {
    const nullParser: RustParser = { parse: () => null };
    withRustFixture({ "src/lib.rs": "pub fn broken() {}" }, (context) => {
      expect(() => collectFactCatalog(context, [createRustSourceTreeQuery(nullParser)]))
        .toThrow(/Rust source src\/lib\.rs did not parse cleanly\./u);

      const limits: { file: string; detail: string; kind?: string }[] = [];
      const catalog = collectFactCatalog(context, [
        createRustSourceTreeQuery(nullParser, [], [], (file, detail, _target, kind) => limits.push({ file, detail, kind })),
      ]);
      expect(limits).toContainEqual({
        detail: expect.stringContaining("Rust source src/lib.rs did not parse cleanly."),
        file: "src/lib.rs",
        kind: "module",
      });
      expect(createCodebaseModel(catalog).files.toArray()).toEqual([]);
    });

    const engine = openEngine(snapshotFromFiles({ "src/lib.rs": "pub fn broken() {}" }), {
      cache: false,
      providers: [rust({ parser: nullParser })],
    });
    expect(engine.query().files("src/lib.rs").declarations().all().limits).toContainEqual(expect.objectContaining({
      kind: "parse-error",
      location: { file: "src/lib.rs" },
      provider: "rust",
    }));
  });

  it("keeps #[cfg]-alternate duplicate use bindings deterministic across fixpoint resolution", () => {
    const files: Record<string, string> = {
      "Cargo.toml": "[package]\nname = \"cfg_dup\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": [
        "pub mod a;",
        "pub mod b;",
        "#[cfg(feature = \"alt\")] pub use crate::a as chosen;",
        "#[cfg(not(feature = \"alt\"))] pub use crate::b as chosen;",
        "#[cfg(feature = \"alt\")] use crate::a::Shared;",
        "#[cfg(not(feature = \"alt\"))] use crate::b::Shared;",
        "pub use chosen::OnlyA;",
        ...Array.from({ length: 12 }, (_, idx) => `pub mod m${idx};`),
      ].join("\n"),
      "src/a.rs": "pub struct Shared;\npub struct OnlyA;",
      "src/b.rs": "pub struct Shared;",
    };
    for (let idx = 0; idx < 12; idx += 1) files[`src/m${idx}.rs`] = "";

    const snap = new SnapshotFileSystem(snapshotFromFiles(files));
    const cargo = buildRustCargoFacts(snap)!;
    const ctx: QueryContext = {
      files: snap,
      layers: [],
      project: undefined,
      rootDirectory: snap.root,
      sourceModules: Object.keys(files).filter((f) => f.endsWith(".rs")).sort().map((filePath) => ({ filePath, kind: "production" })),
      sourceRoots: ["."],
    };
    const loaded = loadRustModules(ctx, parser, cargo.crates);
    const useLimits: { file: string; line: number; detail: string }[] = [];
    const { edges } = resolveRustUses(loaded, useLimits, cargo.dependencies, cargo.crates);
    expect(useLimits).toEqual([]);
    expect(edges.some(({ consumer, target }) => consumer === "src/lib.rs" && target === "src/a.rs")).toBe(true);
    expect(edges.some(({ consumer, target }) => consumer === "src/lib.rs" && target === "src/b.rs")).toBe(true);

    const tree = collectRustCrateTree(files, Object.keys(files), parser);
    expect(tree.limits.filter(({ kind }) => kind === "use-unresolved")).toEqual([]);
  });
});
