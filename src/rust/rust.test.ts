import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { beforeAll, describe, expect, it } from "@jest/globals";
import { Language, Parser } from "web-tree-sitter";

import { collectArchitectureFacts } from "../core";
import { collectFactCatalog, createCodebaseModel, type QueryContext } from "../querying";
import { SnapshotFileSystem, captureDirectory } from "../snapshot";

import { createRustSourceTreeQuery, createRustSyntaxQuery, rustParserWasmPath, rustSyntaxFactsKey } from "./index";
import { buildRustCargoFacts } from "./cargo";

let parser: Parser;

beforeAll(async () => {
  await Parser.init();
  parser = new Parser();
  // Bytes, not a path: web-tree-sitter loads a path with a dynamic import that Jest's CommonJS sandbox rejects.
  parser.setLanguage(await Language.load(fs.readFileSync(rustParserWasmPath())));
});

const withRustFixture = <T>(files: Readonly<Record<string, string>>, inspect: (context: QueryContext) => T): T => {
  const rootDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "architecture-rust-"));
  try {
    for (const [filePath, source] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(rootDirectory, filePath)), { recursive: true });
      fs.writeFileSync(path.join(rootDirectory, filePath), source);
    }
    const snapshot = new SnapshotFileSystem(captureDirectory(rootDirectory, "fixture", { capture: () => true }));
    return inspect({
      files: snapshot,
      layers: [{ name: "source", root: path.join(snapshot.root, "src") }],
      project: undefined,
      rootDirectory: snapshot.root,
      sourceModules: Object.keys(files).sort().map((filePath) => ({
        filePath,
        kind: filePath.startsWith("tests/") ? "test" : "production",
      })),
      sourceRoots: ["."],
    });
  } finally {
    fs.rmSync(rootDirectory, { force: true, recursive: true });
  }
};

const treeModel = (context: QueryContext) =>
  createCodebaseModel(collectFactCatalog(context, [createRustSourceTreeQuery(parser)]));

describe("Rust source-tree facts", () => {
  it("resolves use paths through the module tree and leaves other crates out", () => {
    withRustFixture({
      "src/lib.rs": "pub mod db;\npub mod handlers;\nuse crate::db::repo::Repo;",
      "src/db/mod.rs": "pub mod repo;\npub mod sql;",
      "src/db/repo.rs": [
        "use super::sql::FIND;",
        "use crate::handlers::clans::List;",
        "use std::fmt;",
        "pub struct Repo;",
        "#[cfg(test)]",
        "mod tests { use super::*; }",
      ].join("\n"),
      "src/db/sql.rs": "pub const FIND: &str = \"SELECT 1\";",
      "src/handlers/mod.rs": "pub mod clans;",
      "src/handlers/clans.rs": [
        "use crate::db::{repo::{self, Repo}, sql::*};",
        "pub use crate::db::repo::Repo as Aliased;",
        "pub struct List;",
        "use tokio_postgres::Client;",
      ].join("\n"),
      "tests/clans.rs": "mod common;\nuse common::helper;\nuse clans::db::repo::Repo;",
      "tests/common/mod.rs": "pub fn helper() {}",
    }, (context) => {
      const edges = treeModel(context).moduleEdges.toArray();
      expect(edges.map(({ consumer, kind, line, specifier, target }) => ({ consumer, kind, line, specifier, target }))).toEqual([
        { consumer: "src/db/repo.rs", kind: "import", line: 1, specifier: "super::sql::FIND", target: "src/db/sql.rs" },
        { consumer: "src/db/repo.rs", kind: "import", line: 2, specifier: "crate::handlers::clans::List", target: "src/handlers/clans.rs" },
        { consumer: "src/handlers/clans.rs", kind: "import", line: 1, specifier: "crate::db::repo::self", target: "src/db/repo.rs" },
        { consumer: "src/handlers/clans.rs", kind: "import", line: 1, specifier: "crate::db::sql", target: "src/db/sql.rs" },
        { consumer: "src/handlers/clans.rs", kind: "re-export", line: 2, specifier: "crate::db::repo::Repo", target: "src/db/repo.rs" },
        { consumer: "src/lib.rs", kind: "import", line: 3, specifier: "crate::db::repo::Repo", target: "src/db/repo.rs" },
        { consumer: "tests/clans.rs", kind: "import", line: 2, specifier: "common::helper", target: "tests/common/mod.rs" },
      ]);
    });
  });

  it("accepts the layouts Cargo allows: path attributes, cfg alternatives, a nested tests directory and a file shared by two crates", () => {
    withRustFixture({
      "src/lib.rs": [
        "#[cfg(unix)]", "#[path = \"sys/unix.rs\"]", "mod sys;",
        "#[cfg(feature = \"x\")]", "pub mod ser;", "#[cfg(not(feature = \"x\"))]", "mod ser;",
        "use crate::sys::os;",
        "mod nested;",
      ].join("\n"),
      "src/nested.rs": "mod tests;",
      "src/nested/tests/mod.rs": "mod cases;\npub fn helper() {}",
      "src/nested/tests/cases.rs": "use super::helper;",
      "src/sys/unix.rs": "pub fn os() {}",
      "src/ser.rs": "",
      "tests/a.rs": "mod support;\nuse support::helper;",
      "tests/b.rs": "mod support;",
      "tests/support/mod.rs": "pub fn helper() {}",
    }, (context) => {
      expect(treeModel(context).moduleEdges.toArray().map(({ consumer, target }) => ({ consumer, target }))).toEqual([
        { consumer: "src/lib.rs", target: "src/sys/unix.rs" },
        { consumer: "src/nested/tests/cases.rs", target: "src/nested/tests/mod.rs" },
        { consumer: "tests/a.rs", target: "tests/support/mod.rs" },
      ]);
    });
  });


  it("emits module declarations, pub visibility, pass-through and layer facts", () => {
    withRustFixture({
      "src/lib.rs": "pub mod parts;\npub(crate) use parts::Part;",
      "src/parts.rs": [
        "pub struct Part;", "pub(crate) fn hidden() {}", "trait Shape {}", "enum Kind {}", "const LIMIT: u8 = 1;",
        "type Alias = u8;", "mod inner { pub fn nested() {} }",
      ].join("\n"),
    }, (context) => {
      const model = treeModel(context);
      expect(model.files.toArray().map(({ filePath, layer, ast }) => ({ filePath, layer, passThrough: ast.passThrough }))).toEqual([
        { filePath: "src/lib.rs", layer: "source", passThrough: true },
        { filePath: "src/parts.rs", layer: "source", passThrough: false },
      ]);
      expect(model.declarations.toArray().map(({ exported, kind, line, name }) => ({ exported, kind, line, name }))).toEqual([
        { exported: true, kind: "namespace", line: 1, name: "parts" },
        { exported: true, kind: "class", line: 1, name: "Part" },
        { exported: false, kind: "function", line: 2, name: "hidden" },
        { exported: false, kind: "interface", line: 3, name: "Shape" },
        { exported: false, kind: "enum", line: 4, name: "Kind" },
        { exported: false, kind: "variable", line: 5, name: "LIMIT" },
        { exported: false, kind: "type", line: 6, name: "Alias" },
        { exported: false, kind: "namespace", line: 7, name: "inner" },
      ]);
      expect(model.directories.toArray().map(({ directoryPath }) => directoryPath)).toEqual([".", "src"]);
    });
  });

  it.each([
    ["a mod with no file in the population", { "src/lib.rs": "mod missing;" }, /`mod missing;` in src\/lib\.rs resolves to none of/u],
    ["a file no crate root reaches", { "src/lib.rs": "", "src/stray.rs": "" }, /src\/stray\.rs is not reachable/u],
    ["super above the crate root", { "src/lib.rs": "use super::x;" }, /climbs above its crate root/u],
  ])("fails on %s", (_name, files, message) => {
    withRustFixture(files, (context) => {
      expect(() => treeModel(context)).toThrow(message);
    });
  });
});

describe("Rust syntax facts", () => {
  it("reads string literals through macros and raw strings, and flags test code exactly", () => {
    withRustFixture({
      "src/lib.rs": [
        "fn a() {",
        "  let q = format!(\"SELECT {} FROM t\", 1);",
        "  client.query(r#\"DELETE FROM x\"#, &[]);",
        "}",
        "#[cfg(test)]",
        "mod tests { const SETUP: &str = \"INSERT INTO t\"; #[test] fn t() { println!(\"hi\"); } }",
        "#[cfg(test)]",
        "mod external;",
        "#[cfg(not(test))]",
        "mod real { const A: &str = \"kept\"; }",
        "#[test]",
        "fn standalone() { let _ = \"in test fn\"; }",
      ].join("\n"),
    }, (context) => {
      const facts = createRustSyntaxQuery(parser).collect(context);
      expect(facts.flatMap((fact) => fact.kind === "string-literal"
        ? [[fact.text, fact.line, fact.inMacro, fact.inTestCode]] : [])).toEqual([
        ["SELECT {} FROM t", 2, true, false],
        ["DELETE FROM x", 3, false, false],
        ["INSERT INTO t", 6, false, true],
        ["hi", 6, true, true],
        ["kept", 10, false, false],
        ["in test fn", 12, false, true],
      ]);
      expect(facts.flatMap((fact) => fact.kind === "test-module" ? [[fact.line, fact.inline]] : [])).toEqual([[6, true], [8, false]]);
    });
  });
});

describe("Rust source-tree query in a run", () => {
  const config = {
    layers: [{ name: "source", path: "src" }], moduleKind: () => "production" as const,
    queries: [] as ReturnType<typeof createRustSourceTreeQuery>[], rules: [() => []],
    sourceGlobs: ["src/**/*.rs"], sourceRoots: ["src"],
  };

  it("discovers sources from the globs without a tsconfig or TypeScript project", () => {
    withRustFixture({ "src/lib.rs": "mod a;\nmod b;", "src/a.rs": "use crate::b;", "src/b.rs": "" }, ({ rootDirectory }) => {
      const model = collectArchitectureFacts(rootDirectory, { ...config, queries: [createRustSourceTreeQuery(parser)] });
      expect(model.files.toArray().map(({ filePath }) => filePath)).toEqual(["src/a.rs", "src/b.rs", "src/lib.rs"]);
      expect(model.moduleEdges.toArray().map(({ consumer, target }) => ({ consumer, target }))).toEqual([
        { consumer: "src/a.rs", target: "src/b.rs" },
      ]);
    });
  });

  it("still validates the globs and exposes syntax facts beside the tree", () => {
    withRustFixture({ "src/lib.rs": "const Q: &str = \"SELECT 1\";" }, ({ rootDirectory }) => {
      const queries = [createRustSourceTreeQuery(parser), createRustSyntaxQuery(parser)];
      expect(() => collectArchitectureFacts(rootDirectory, { ...config, queries: [queries[0]], sourceGlobs: [" "] }))
        .toThrow(/non-empty source globs/u);
      const model = collectArchitectureFacts(rootDirectory, { ...config, queries: [queries[0], queries[1]] });
      expect(model.facts.read(rustSyntaxFactsKey).map((fact) => fact.kind)).toEqual(["string-literal"]);
    });
  });

  it("normalises root Cargo paths, standalone package deps, and two-pass re-exports / own-crate uses", () => {
    withRustFixture({
      "Cargo.toml": "[package]\nname = \"solo\"\nversion = \"0.1.0\"\n[dependencies]\nserde = \"1\"\n[dev-dependencies]\nsolo = { path = \".\" }\n",
      "src/lib.rs": "pub mod inner;\npub use inner::Item;\npub(crate) use inner::CrateItem;",
      "src/inner.rs": "pub struct Item;\npub struct CrateItem;",
    }, (context) => {
      const cargo = buildRustCargoFacts(context.files);
      expect(cargo?.crates.map(({ directory, external, id, libRoot }) => ({ directory, external, id, libRoot }))).toEqual([
        { directory: "", external: 1, id: "solo", libRoot: "src/lib.rs" },
      ]);
      expect(cargo?.dependencies.map(({ from, kind, to }) => ({ from, kind, to }))).toEqual([
        { from: "solo", kind: "dev", to: "solo" },
      ]);
    });

    withRustFixture({
      "Cargo.toml": "[workspace]\nmembers = [\".\", \"crates/sub/\"]\nexclude = [\"crates/skip/\"]\n[package]\nname = \"root-pkg\"\nversion = \"0.1.0\"\n",
      "crates/sub/Cargo.toml": "[package]\nname = \"sub\"\nversion = \"0.1.0\"\n[dependencies]\nroot-pkg = { path = \"../..\" }\n",
      "crates/skip/Cargo.toml": "[package]\nname = \"skip\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": "mod inner;\npub use inner::Shared;\nuse crate::Missing;",
      "src/inner.rs": "pub struct Shared;",
      "crates/sub/src/lib.rs": "pub use root_pkg::Shared;",
      "crates/sub/tests/it.rs": "use sub::Shared;\nuse root_pkg::Shared as RootShared;",
    }, (context) => {
      const cargo = buildRustCargoFacts(context.files)!;
      expect(cargo.crates.map(({ id }) => id).sort()).toEqual(["root-pkg", "sub"]);
      expect(cargo.dependencies.map(({ from, to }) => [from, to])).toEqual([["sub", "root-pkg"]]);
      const useLimits: { file: string; line: number; detail: string }[] = [];
      const model = createCodebaseModel(collectFactCatalog(context, [
        createRustSourceTreeQuery(parser, cargo.crates, cargo.dependencies, () => {}, (limit) => useLimits.push(limit)),
      ]));
      expect(model.moduleEdges.toArray().map(({ consumer, kind, target }) => [consumer, kind, target])).toEqual([
        ["crates/sub/src/lib.rs", "re-export", "src/lib.rs"],
        ["crates/sub/tests/it.rs", "import", "crates/sub/src/lib.rs"],
        ["crates/sub/tests/it.rs", "import", "src/lib.rs"],
        ["src/lib.rs", "re-export", "src/inner.rs"],
      ]);
      expect(useLimits.map(({ file, line }) => [file, line])).toEqual([["src/lib.rs", 3]]);
    });
  });

  it("follows #[path] attributes on inline mod blocks including nested overrides", () => {
    withRustFixture({
      "src/lib.rs": "#[path = \"shared\"]\npub mod shared { pub mod leaf; }\npub mod sub;\nuse crate::shared::leaf::Leaf;\nuse crate::sub::Deep;",
      "src/shared/leaf.rs": "pub struct Leaf;",
      "src/sub.rs": "#[path = \"custom_dir\"]\npub mod nested { #[path = \"../alt/deep.rs\"] pub mod inner; }\npub use nested::inner::Deep;",
      "src/alt/deep.rs": "pub struct Deep;",
    }, (context) => {
      expect(treeModel(context).moduleEdges.toArray().map(({ consumer, target }) => [consumer, target])).toEqual([
        ["src/lib.rs", "src/shared/leaf.rs"],
        ["src/lib.rs", "src/sub.rs"],
        ["src/sub.rs", "src/alt/deep.rs"],
      ]);
    });
  });
});
