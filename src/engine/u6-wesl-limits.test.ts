import { beforeAll, describe, expect, it } from "@jest/globals";
import fs from "node:fs";
import path from "node:path";

import { collectArchitectureFacts } from "../core";
import { createRustSourceTreeQuery, type RustParser } from "../rust";
import { createSnapshot, snapshotFromFiles } from "../snapshot";
import { createNagaOnlyWgslParser, normaliseWgsl, type WgslByteSpan, type WgslFacts, type WgslParser, type WgslParserResult, type WgslSyntaxFunction } from "../wgsl";

import { openEngine, queryModel, rust, typescript, wgsl, type EngineProvider } from "./index";
import { loadParser } from "./navigation.fixture";

let rustParser: RustParser;

beforeAll(async () => {
  rustParser = await loadParser();
});

const nagaParser = createNagaOnlyWgslParser(
  fs.readFileSync(path.resolve(__dirname, "../wgsl/naga_bridge.wasm")),
  "u6-limits-naga-30.0.2",
);

const spanOf = (text: string, value: string, from = 0): WgslByteSpan => {
  const start = text.indexOf(value, from);
  if (start < 0) throw new Error(`Fixture is missing ${value}`);
  return [
    new TextEncoder().encode(text.slice(0, start)).length,
    new TextEncoder().encode(text.slice(0, start + value.length)).length,
  ];
};

const fnFact = (text: string, snippet: string, name: string, calls: WgslSyntaxFunction["calls"] = []): WgslSyntaxFunction => ({
  bindings: [], calls, name, span: spanOf(text, snippet), stages: [],
});

const pairedWgslParser: WgslParser = {
  key: "u6-limits-paired-30.0.2",
  parse(text): WgslParserResult {
    if (text.includes("import ")) {
      return { syntaxUnavailable: "unlowered wesl", ir: { ok: false, version: "30.0.2", error: "unlowered wesl" } };
    }
    if (!text.includes("fn main()")) {
      const functions = text.includes("fn b_fn()") ? [fnFact(text, "fn b_fn() {}", "b_fn")] : [];
      return {
        syntax: { aliases: [], functions, types: [] },
        ir: {
          ok: true, version: "30.0.2",
          functions: functions.map((func) => ({
            calls: [], canonicalCertainty: "structural (IR)", canonicalForm: `naga-ir:${func.name}`,
            canonicalKind: "naga-ir", canonicalVersion: "30.0.2", isTrivial: true, locationDerived: false,
            name: func.name, span: { start: func.span[0], end: func.span[1] }, stage: null,
          })),
        },
      };
    }
    const callPhrase = spanOf(text, "helper()", text.indexOf("fn main()"));
    const callName = spanOf(text, "helper", text.indexOf("fn main()"));
    const funcs = [
      fnFact(text, "fn helper() {}", "helper"),
      fnFact(text, "fn main() { helper(); }", "main", [
        { name: "helper", nameSpan: callName, phrase: callPhrase, shape: "expression" },
      ]),
    ];
    return {
      syntax: { aliases: [], functions: funcs, types: [] },
      ir: {
        ok: true, version: "30.0.2",
        functions: funcs.map((func) => ({
          calls: func.name === "main" ? [{
            callKind: "user", callee: "helper", span: { start: callName[0], end: callPhrase[1] }, target: "helper",
          }] : [],
          canonicalCertainty: "structural (IR)", canonicalForm: `naga-ir:${func.name}`,
          canonicalKind: "naga-ir", canonicalVersion: "30.0.2", isTrivial: func.name === "helper", locationDerived: false,
          name: func.name, span: { start: func.span[0], end: func.span[1] }, stage: null,
        })),
      },
    };
  },
};

const mixedFiles = {
  "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022" }, include: ["src/**/*.ts"] }),
  "src/a.ts": "import { b } from \"./b\"; import \"ext-pkg\"; export function entry() { return b; }",
  "src/b.ts": "export const b = 1;",
  "wesl.toml": "root = \"shaders\"\n",
  "shaders/a.wgsl": "fn helper() {}\nfn main() { helper(); }\n",
  "shaders/a.wesl": "import package::b;\n",
  "shaders/b.wesl": "fn b_fn() {}\n",
  "Cargo.toml": "[package]\nname = \"demo\"\nversion = \"0.1.0\"\n",
  "src/lib.rs": "pub fn item() {}\n",
} as const;

describe("WESL import limits and non-Rust where() eligibility", () => {
  it("routes sites({ kind: 'import' }) to TS union WGSL without spurious cross-provider limits", () => {
    const mixed = openEngine(snapshotFromFiles(mixedFiles), {
      cache: false,
      providers: [typescript({ tsconfig: "tsconfig.json" }), wgsl({ parser: nagaParser }), rust({ parser: rustParser })],
    });
    const unionSites = mixed.query().sites({ kind: "import" });
    const unionResult = unionSites.all();
    expect(unionResult.items.map(({ location }) => location.file).sort()).toEqual(["shaders/a.wesl", "src/a.ts"]);
    expect(unionResult.items.map(({ provider }) => provider).sort()).toEqual(["typescript", "wgsl"]);
    expect(unionResult.limits.some(({ provider, kind }) => provider === "rust" && kind === "not-collected")).toBe(false);
    expect(unionSites.expect(2).ok).toBe(true);

    const wgslOnly = openEngine(snapshotFromFiles({
      "wesl.toml": "root = \"shaders\"\n",
      "shaders/ok.wesl": "import package::helper;\n",
      "shaders/helper.wesl": "fn helper() {}",
      "shaders/broken.wesl": "import package::missing;\n",
    }), { cache: false, providers: [wgsl({ parser: nagaParser })] });
    const wgslSites = wgslOnly.query().sites({ kind: "import" }).all();
    expect(wgslSites.items.map(({ location }) => location.file).sort()).toEqual(["shaders/broken.wesl", "shaders/ok.wesl"]);
    expect(wgslSites.limits.some(({ provider, kind }) => provider === "wgsl" && kind === "unresolved-import")).toBe(true);
    expect(wgslSites.limits.some(({ provider }) => provider === "typescript")).toBe(false);

    const rustOnly = openEngine(snapshotFromFiles({
      "Cargo.toml": "[package]\nname = \"demo\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": "pub fn item() {}\n",
    }), { cache: false, providers: [rust({ parser: rustParser })] });
    const rustImportSites = rustOnly.query().sites({ kind: "import" }).expect(0);
    expect(rustImportSites.ok).toBe(false);
    expect(rustImportSites.limits.some(({ provider, kind, detail }) =>
      provider === "rust" && kind === "not-collected" && detail.includes("rust collects no site:import facts"))).toBe(true);
  });

  it("does not charge non-Rust where() attribute filters with rust:architecture limits", () => {
    const snap = snapshotFromFiles(mixedFiles);
    for (const providers of [
      [typescript({ tsconfig: "tsconfig.json" })],
      [typescript({ tsconfig: "tsconfig.json" }), rust({ parser: rustParser })],
    ]) {
      const engine = openEngine(snap, { cache: false, providers });
      const declWhere = engine.query().files("src/**/*.ts").declarations().where({ attrs: { visibility: "pub" } }).all();
      const siteWhere = engine.query().files("src/**/*.ts").sites({ kind: "import" }).where({ attrs: { inCfgTest: false, targetFile: "src/b.ts" } }).all();
      expect(declWhere.limits.some(({ detail }) => detail.includes("typescript collects no rust:architecture facts"))).toBe(false);
      expect(siteWhere.limits.some(({ detail }) => detail.includes("typescript collects no rust:architecture facts"))).toBe(false);
      expect(declWhere.limits).toEqual([]);
      expect(siteWhere.limits.filter(({ kind }) => kind === "not-collected")).toEqual([]);
    }

    for (const providers of [
      [wgsl({ parser: pairedWgslParser })],
      [wgsl({ parser: pairedWgslParser }), rust({ parser: rustParser })],
    ]) {
      const engine = openEngine(snap, { cache: false, providers });
      const callWhere = engine.query().files("shaders/*.wgsl").sites({ kind: "call" })
        .where({ attrs: { callKind: "user", targetFile: "shaders/a.wgsl" } }).expect(1);
      const weslWhere = engine.query().files("shaders/*.wesl").sites({ kind: "import" })
        .where({ attrs: { targetFile: "shaders/b.wesl" } }).expect(1);
      expect(callWhere.limits.some(({ detail }) => detail.includes("wgsl collects no rust:architecture facts"))).toBe(false);
      expect(weslWhere.limits.some(({ detail }) => detail.includes("wgsl collects no rust:architecture facts"))).toBe(false);
      expect([callWhere.ok, callWhere.count, callWhere.limits]).toEqual([true, 1, []]);
      expect([weslWhere.ok, weslWhere.count, weslWhere.limits]).toEqual([true, 1, []]);
    }

    const model = collectArchitectureFacts(snapshotFromFiles({ "src/lib.rs": "pub fn item() {}" }), {
      layers: [{ name: "source", path: "src" }],
      moduleKind: () => "production",
      queries: [createRustSourceTreeQuery(rustParser)],
      rules: [() => []],
      sourceGlobs: ["src/**/*.rs"],
      sourceRoots: ["src"],
    });
    const legacy = queryModel(model);
    const vis = legacy.query().declarations().where({ attrs: { visibility: "pub" } }).expect(0);
    const loc = legacy.query().files("src/lib.rs").where({ attrs: { prodLineCount: 1 } }).expect(0);
    expect([vis.ok, vis.limits.some(({ detail }) => detail.includes("rust collects no rust:architecture facts"))]).toEqual([false, true]);
    expect([loc.ok, loc.limits.some(({ detail }) => detail.includes("rust collects no rust:architecture facts"))]).toEqual([false, true]);
  });

  it("fails closed on uncaptured .wesl files and uncaptured directories matching **/*.wesl", () => {
    for (const reason of ["not-selected", "too-large"] as const) {
      const engine = openEngine(createSnapshot({
        files: { "wesl.toml": "root = \"shaders\"\n", "shaders/a.wesl": "fn a() {}\n" },
        label: `uncaptured-wesl-${reason}`,
        source: "memory",
        uncaptured: [{ kind: "file", path: "shaders/omitted.wesl", reason, ...(reason === "too-large" ? { size: 99 } : {}) }],
      }), { cache: false, providers: [wgsl({ parser: nagaParser })] });
      const result = engine.query().files("shaders/omitted.wesl").expect(0);
      expect([result.ok, result.limits.some(({ kind, location }) => kind === "uncaptured" && location?.file === "shaders/omitted.wesl")])
        .toEqual([false, true]);
    }

    const dirEngine = openEngine(createSnapshot({
      files: { "wesl.toml": "root = \"shaders\"\n", "shaders/a.wesl": "fn a() {}\n" },
      label: "uncaptured-wesl-dir",
      source: "memory",
      uncaptured: [{ kind: "directory", path: "shaders/extra", reason: "not-selected" }],
    }), { cache: false, providers: [wgsl({ parser: nagaParser })] });
    const allWesl = dirEngine.query().files("**/*.wesl").expect(1);
    const scopedDir = dirEngine.query().files("shaders/extra/**/*.wesl").expect(0);
    expect(allWesl.ok).toBe(false);
    expect(allWesl.limits.some(({ kind, pathKind, location }) =>
      kind === "uncaptured" && pathKind === "directory" && location?.file === "shaders/extra")).toBe(true);
    expect(scopedDir.ok).toBe(false);
  });

  it("fails closed with not-collected when WgslFacts omits imports without setting importsCollected", () => {
    const base = wgsl({ parser: nagaParser });
    const facts: WgslFacts = {
      files: [{
        filePath: "s/a.wesl",
        functions: [],
        irOnly: { error: "unlowered wesl", functions: [], unavailable: "syntax not collected" },
        types: [],
      }],
      syntaxCollected: false,
    };
    const provider: EngineProvider = {
      ...base,
      collect: (files) => ({ ...base.collect(files), output: normaliseWgsl(facts, ["s/a.wesl"]) }),
    };
    const engine = openEngine(snapshotFromFiles({ "s/a.wesl": "import package::missing;\n" }), {
      cache: false,
      providers: [provider],
    });
    const importSites = engine.query().files("s/a.wesl").sites({ kind: "import" });
    const sitesResult = importSites.expect(0);
    const importsResult = importSites.imports().expect(0);
    expect([
      sitesResult.ok,
      sitesResult.limits.some(({ kind, provider: limitProvider }) => kind === "not-collected" && limitProvider === "wgsl"),
    ]).toEqual([false, true]);
    expect([
      importsResult.ok,
      importsResult.limits.some(({ kind, provider: limitProvider }) => kind === "not-collected" && limitProvider === "wgsl"),
    ]).toEqual([false, true]);
  });
});
