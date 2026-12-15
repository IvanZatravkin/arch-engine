import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { beforeAll, describe, expect, it } from "@jest/globals";
import { Language, Parser } from "web-tree-sitter";

import { collectFactCatalog, createCodebaseModel, type QueryContext } from "../querying";
import { SnapshotFileSystem, captureDirectory, createSnapshot } from "../snapshot";

import { buildRustCargoFacts } from "./cargo";
import { createRustSourceTreeQuery, rustParserWasmPath } from "./index";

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
});
