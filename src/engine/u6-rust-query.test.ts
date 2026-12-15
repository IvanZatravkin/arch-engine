import { beforeAll, describe, expect, it, jest } from "@jest/globals";

import { collectArchitectureFacts } from "../core";
import { createRustSourceTreeQuery, type RustParser } from "../rust";
import { snapshotFromFiles } from "../snapshot";

import {
  clearStoreCache,
  createMemoryStoreCache,
  openEngine,
  QueryError,
  queryModel,
  rust,
  typescript,
  type EngineProvider,
} from "./index";
import { loadParser } from "./navigation.fixture";
import type { RustProviderOptions } from "./rust-provider";

let parser: RustParser;

beforeAll(async () => {
  parser = await loadParser();
});

const mixedWorkspace = () => snapshotFromFiles({
  "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022" }, include: ["src/**/*.ts"] }),
  "src/app.ts": "import 'npm-external'; export function tsEntry() { return 1; }",
  "Cargo.toml": [
    "[workspace]",
    "members = [\"crates/sim_a\", \"crates/render_b\"]",
    "[workspace.lints.rust]",
    "unsafe_code = \"forbid\"",
  ].join("\n"),
  "crates/sim_a/Cargo.toml": "[package]\nname = \"sim_a\"\nversion = \"0.1.0\"\n[lints]\nworkspace = true\n",
  "crates/sim_a/src/lib.rs": "pub struct Alpha;\npub struct Beta;\npub struct TestOnly;",
  "crates/render_b/Cargo.toml": [
    "[package]",
    "name = \"render_b\"",
    "version = \"0.1.0\"",
    "[dependencies]",
    "sim_a = { path = \"../sim_a\" }",
    "serde = \"1\"",
    "[lints]",
    "workspace = true",
  ].join("\n"),
  "crates/render_b/src/lib.rs": [
    "#![allow(dead_code, clippy::all)]",
    "use sim_a::{Alpha, Beta};",
    "#[cfg(test)] use sim_a::TestOnly;",
    "pub fn render(a: Alpha, b: Beta) -> (Alpha, Beta) { let _ = sim_a::Alpha; (a, b) }",
  ].join("\n"),
});

describe("Rust engine cross-lane queries and fail-closed contracts", () => {
  it("queries packages(crate), extensions(cargo-lint), traversable site:use edges, and fromJSON parity", () => {
    const engine = openEngine(mixedWorkspace(), {
      cache: false,
      providers: [typescript({ tsconfig: "tsconfig.json" }), rust({ parser, parserKey: "u6-mixed" })],
    });

    const crates = engine.query().packages({ kind: "crate" }).where({ attrs: { hasLints: true, lintsInherited: true } }).expect(2);
    expect([crates.ok, crates.count, crates.limits]).toEqual([true, 2, []]);
    expect(engine.query().packages({ kind: "crate", name: "render_b" }).dependencies().one().name).toBe("sim_a");
    expect(engine.query().packages({ kind: "crate", name: "render_b" }).dependencies({ external: true }).one().name).toBe("serde");
    expect(engine.query().packages({ kind: "external" }).all().items.map(({ name, provider }) => [name, provider]).sort())
      .toEqual([["npm-external", "typescript"], ["serde", "rust"]]);

    const lints = engine.query().extensions({ kind: "cargo-lint" })
      .where({ attrs: { scope: "workspace", lint: "unsafe_code", level: "forbid" } }).expect(1);
    expect([lints.ok, lints.limits]).toEqual([true, []]);
    expect(engine.query().packages({ kind: "crate", name: "render_b" }).extensions({ kind: "cargo-lint" }).one().qualifiedName)
      .toBe("rust::unsafe_code");

    const useImports = engine.query().files("crates/render_b/src/lib.rs")
      .sites({ kind: "use" }).where({ attrs: { inCfgTest: false } }).imports();
    const useTargets = engine.query().files("crates/render_b/src/lib.rs")
      .sites({ kind: "use" }).where({ attrs: { inCfgTest: false } }).targets({ kind: "imports" });

    expect(useImports.expect(1).ok).toBe(true);
    expect(useImports.one().location.file).toBe("crates/sim_a/src/lib.rs");
    expect(useTargets.expect(1).ok).toBe(true);

    // Multi-leaf braced `use` keeps distinct `site` edges in touched.relations even when targeting one module.
    const inspected = useTargets.inspect();
    expect(inspected.touched.relations.map(({ kind }) => kind)).toEqual(["imports", "imports"]);
    expect(new Set(inspected.touched.relations.map(({ site }) => site)).size).toBe(2);
    expect(engine.fromJSON(useImports.toString()).inspect()).toEqual(useImports.inspect());

    // Mixed TS + Rust queries do not emit spurious cross-provider limits.
    expect(engine.query().files("src/**/*.ts").declarations().expect(1).ok).toBe(true);
    expect(engine.query().files("crates/**/*.rs").sites({ kind: "type-reference" }).expect(4).limits).toEqual([]);
    expect(engine.query().files("crates/**/*.rs").declarations().where({ attrs: { visibility: "pub", hasDoc: false } }).all().limits)
      .toEqual([]);
  });

  it("throws QueryError(invalid-step) when where() filters non-scalar lintNames or attributeSpan", () => {
    const engine = openEngine(mixedWorkspace(), {
      cache: false,
      providers: [rust({ parser, parserKey: "u6-non-scalar" })],
    });

    for (const key of ["lintNames", "attributeSpan"] as const) {
      let caught: QueryError | undefined;
      try {
        engine.query().sites({ kind: "lint-attribute" }).where({ attrs: { [key]: "dead_code" } }).all();
      } catch (error) {
        caught = error as QueryError;
      }
      expect(caught).toBeInstanceOf(QueryError);
      expect(caught?.code).toBe("invalid-step");
    }
  });

  it("keeps legacy queryModel fail-closed on rust:architecture families", () => {
    const snapshot = snapshotFromFiles({ "src/lib.rs": "pub fn item() {}" });
    const model = collectArchitectureFacts(snapshot, {
      layers: [{ name: "source", path: "src" }],
      moduleKind: () => "production",
      queries: [createRustSourceTreeQuery(parser)],
      rules: [() => []],
      sourceGlobs: ["src/**/*.rs"],
      sourceRoots: ["src"],
    });
    const legacy = queryModel(model);

    const typeRefs = legacy.query().sites({ kind: "type-reference" }).expect(0);
    expect([typeRefs.ok, typeRefs.limits.some(({ kind }) => kind === "not-collected")]).toEqual([false, true]);
    const docs = legacy.query().declarations().where({ attrs: { hasDoc: true } }).expect(0);
    expect([docs.ok, docs.limits.some(({ kind }) => kind === "not-collected")]).toEqual([false, true]);
    const crateRoots = legacy.query().files("src/lib.rs").where({ attrs: { isCrateRoot: true } }).expect(1);
    expect([crateRoots.ok, crateRoots.limits]).toEqual([true, []]);
    const metrics = legacy.query().files("src/lib.rs").where({ attrs: { prodLineCount: 1 } }).expect(0);
    expect([metrics.ok, metrics.limits.some(({ kind }) => kind === "not-collected")]).toEqual([false, true]);
    const crates = legacy.query().packages({ kind: "crate" }).expect(0);
    expect([crates.ok, crates.limits.some(({ kind }) => kind === "not-collected")]).toEqual([false, true]);
    expect([...typeRefs.limits, ...docs.limits, ...metrics.limits, ...crates.limits].some(({ provider }) => provider === "typescript")).toBe(false);
  });

  it("isolates store cache across rustArchitecture u6-v2 and opt-in options", () => {
    clearStoreCache();
    const cache = createMemoryStoreCache();
    const snapshot = snapshotFromFiles({
      "src/lib.rs": "pub mod gen;",
      "src/gen.rs": "pub fn gen_fn() {}",
    });
    let collections = 0;
    const wrap = (options: RustProviderOptions): EngineProvider => {
      const base = rust(options);
      return { ...base, collect: (files) => { collections += 1; return base.collect(files); } };
    };

    const plain = wrap({ parser, parserKey: "cache-u6" });
    const withKinds = wrap({ moduleKinds: [{ glob: "src/gen.rs", kind: "generated" }], parser, parserKey: "cache-u6" });
    expect(plain.configKey).toContain("rust-architecture-u6-v2");
    expect(withKinds.configKey).not.toBe(plain.configKey);
    for (const option of ["rawProdLineCount", "inlineUsePaths", "attributeAnchoredSpans"] as const) {
      expect(wrap({ parser, parserKey: "cache-u6", [option]: false }).configKey).toBe(plain.configKey);
      expect(wrap({ parser, parserKey: "cache-u6", [option]: true }).configKey).not.toBe(plain.configKey);
    }

    expect(openEngine(snapshot, { cache, providers: [plain] }).query().files("src/gen.rs").one().subkind).toBe("production");
    clearStoreCache();
    expect(openEngine(snapshot, { cache, providers: [withKinds] }).query().files("src/gen.rs").one().subkind).toBe("generated");
    clearStoreCache();
    expect(openEngine(snapshot, { cache, providers: [withKinds] }).query().files("src/gen.rs").one().subkind).toBe("generated");
    expect(collections).toBe(2);
  });

  it("fails closed for opt-in Rust attributes unless each collector is enabled", () => {
    const snapshot = snapshotFromFiles({
      "src/lib.rs": "// comment\npub mod child;\npub fn call() { crate::child::run(); }",
      "src/child.rs": "pub fn run() {}",
    });
    const plain = openEngine(snapshot, { cache: false, providers: [rust({ parser, parserKey: "u6-opt-in-off" })] });
    const rawMissing = plain.query().files("src/lib.rs").where({ attrs: { rawProdLineCount: 2 } }).expect(0);
    const inlineMissing = plain.query().sites({ kind: "use" }).where({ attrs: { inlinePath: true } }).expect(0);
    expect([rawMissing.ok, rawMissing.limits.some(({ kind, provider }) => kind === "not-collected" && provider === "rust")]).toEqual([false, true]);
    expect([inlineMissing.ok, inlineMissing.limits.some(({ kind, provider }) => kind === "not-collected" && provider === "rust")]).toEqual([false, true]);

    const enabled = openEngine(snapshot, { cache: false, providers: [rust({
      inlineUsePaths: true, parser, parserKey: "u6-opt-in-on", rawProdLineCount: true,
    })] });
    expect(enabled.query().files("src/lib.rs").where({ attrs: { rawProdLineCount: 3 } }).expect(1).ok).toBe(true);
    expect(enabled.query().sites({ kind: "use" }).where({ attrs: { inlinePath: true } }).expect(1).ok).toBe(true);
  });

  it("keeps TypeScript packages and reports incomplete Cargo facts when the Cargo parser is missing", () => {
    let isolated!: typeof import("./index");
    jest.isolateModules(() => {
      jest.doMock("node:module", () => {
        const actual = jest.requireActual("node:module") as typeof import("node:module");
        return {
          ...actual,
          createRequire: (filename: string | URL) => {
            const inner = actual.createRequire(filename);
            return Object.assign((id: string) => {
              if (id === "toml-eslint-parser") {
                throw Object.assign(new Error("Cannot find module 'toml-eslint-parser'"), { code: "MODULE_NOT_FOUND" });
              }
              return inner(id);
            }, inner);
          },
        };
      });
      isolated = require("./index") as typeof import("./index");
    });
    jest.dontMock("node:module");

    const engine = isolated.openEngine(mixedWorkspace(), {
      cache: false,
      providers: [isolated.typescript({ tsconfig: "tsconfig.json" }), isolated.rust({ inlineUsePaths: true, parser })],
    });
    const crates = engine.query().packages({ kind: "crate" }).expect(0);
    expect([crates.ok, crates.limits.some(({ kind, provider }) => kind === "not-collected" && provider === "rust")]).toEqual([false, true]);
    const external = engine.query().packages({ kind: "external" }).all();
    expect(external.items.map(({ name, provider }) => [name, provider])).toEqual([["npm-external", "typescript"]]);
    expect(external.limits).toEqual([expect.objectContaining({ kind: "not-collected", provider: "rust" })]);
    const lints = engine.query().extensions({ kind: "cargo-lint" }).expect(0);
    expect([lints.ok, lints.limits.some(({ kind, provider }) => kind === "not-collected" && provider === "rust")]).toEqual([false, true]);
    const uses = engine.query().files("crates/render_b/src/lib.rs").sites({ kind: "use" });
    const general = uses.expect(3);
    const inline = uses.where({ attrs: { inlinePath: true, targetPath: "sim_a::Alpha" } }).expect(0);
    expect([general.count, general.ok, inline.count, inline.ok]).toEqual([3, false, 0, false]);
    const missing = general.limits.filter(({ kind }) => kind === "not-collected");
    expect(missing).toEqual([expect.objectContaining({
      detail: expect.stringContaining("optional Cargo parser"), kind: "not-collected", provider: "rust",
    })]);
    expect(inline.limits.filter(({ kind }) => kind === "not-collected")).toEqual(missing);
    expect(engine.query().files("crates/sim_a/src/lib.rs").declarations().expect(3).ok).toBe(true);
  });
});
