import { beforeAll, describe, expect, it } from "@jest/globals";

import { defineFactKey, sourceTreeFactsKey, type FactQuery } from "../querying";
import { parseFlags } from "../cli/args";
import { openInput, INPUT_FLAGS } from "../cli/input";
import { createSnapshot, snapshotFromFiles } from "../snapshot";
import { withFixtureDirectory } from "../testing/fixture-directory";

import { engineExtension, QueryError, openEngine, rust, typescript, unavailable, type Engine } from "./index";
import { captureFixture, loadParser, openFixture } from "./navigation.fixture";

let engine: Engine;
beforeAll(async () => {
  engine = await openFixture();
});

const files = (query: { all(): { items: readonly { location: { file: string } }[] } }): string[] =>
  query.all().items.map(({ location }) => location.file);

describe("expect", () => {
  it("passes on the right count and fails on any other with every step's count", () => {
    expect(engine.query().declarations({ name: "encodeSpectrum" }).provider("typescript").expect(2).ok).toBe(true);
    const wrong = engine.query().files("src/audio/**").declarations({ name: "encodeSpectrum" }).provider("typescript").expect(2);
    expect([wrong.ok, wrong.count, wrong.trace.map(({ count }) => count)]).toEqual([false, 1, [4, 1, 1]]);
    expect(wrong.message).toContain("Expected 2, got 1.");
  });

  it("distinguishes collected Rust call sites from unavailable call targets", () => {
    expect(engine.query().files("src/gpu/**").sites({ kind: "call" }).expect(0).ok).toBe(true);
    const rustCalls = engine.query().files("crates/render/src/audio.rs").sites({ kind: "call" }).expect(2);
    expect([rustCalls.count, rustCalls.ok]).toEqual([2, true]);
    const targetFiltered = engine.query().files("crates/render/src/audio.rs").sites({ kind: "call", target: { name: "begin_render_pass" } }).expect(1);
    expect([targetFiltered.count, targetFiltered.ok, targetFiltered.limits.filter(({ kind }) => kind === "not-collected").map(({ provider }) => provider)])
      .toEqual([1, true, []]);
  });

  it("keeps missing source files uncertain inside their file scope", () => {
    const partial = openEngine(createSnapshot({
      files: { "src/a.ts": "export const pick = 1;", "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022" } }) },
      label: "partial", source: "memory", uncaptured: [{ kind: "file", path: "src/b.ts", reason: "too-large", size: 99 }],
    }), { providers: [typescript({ tsconfig: "tsconfig.json" })] });
    const query = partial.query().files("src/b.ts");
    expect(query.expect(0).ok).toBe(false);
    expect(() => query.one()).toThrow(/too-large/u);
  });


  it("keeps broad uniqueness uncertain but ignores files outside provider globs", () => {
    const source = (globs: readonly string[]) => openEngine(createSnapshot({
      files: { "src/a.ts": "export const pick = 1;", "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022" } }) },
      label: "partial", source: "memory", uncaptured: [{ kind: "file", path: "src/b.ts", reason: "too-large", size: 99 }],
    }), { providers: [typescript({ tsconfig: "tsconfig.json", globs })] });
    const broad = source(["src/**/*.ts"]);
    expect(broad.query().declarations({ name: "pick" }).all().items).toHaveLength(1);
    expect(() => broad.query().declarations({ name: "pick" }).one()).toThrow(/src\/b\.ts was not captured/u);
    const narrow = source(["src/a.ts"]).query().files("src/**").expect(1);
    expect([narrow.count, narrow.ok, narrow.limits]).toEqual([1, true, []]);
  });

  it("tracks missing potential importers within the provider's source population", () => {
    const partial = openEngine(createSnapshot({
      files: { "src/a.ts": "export const a = 1;", "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022" } }) },
      label: "partial", source: "memory", uncaptured: [{ kind: "file", path: "src/b.ts", reason: "too-large", size: 99 }],
    }), { providers: [typescript({ tsconfig: "tsconfig.json", globs: ["src/**/*.ts"] })] });
    const reverse = partial.query().files("src/a.ts").importedBy().expect(0);
    expect([reverse.count, reverse.ok, reverse.limits.map(({ location }) => location?.file)]).toEqual([0, false, ["src/b.ts"]]);
    const callers = partial.query().files("src/a.ts").declarations({ name: "a" }).sources().expect(0);
    expect([callers.count, callers.ok, callers.limits.filter(({ kind }) => kind === "uncaptured").map(({ location }) => location?.file)]).toEqual([0, false, ["src/b.ts"]]);
  });
});

describe("explaining an empty step", () => {
  it("counts what the step finds without the narrowing before it", () => {
    const query = engine.query().files("src/gpu/**").declarations({ kind: "class" }).heritage("implements");
    const [, classes, heritage] = query.explain().trace;
    expect([classes.count, classes.relaxed?.count, classes.relaxed?.selected]).toEqual([0, 2, "1 module"]);
    expect(classes.relaxed?.places).toEqual(["src/audio/mp3.ts:3", "src/video/h264.ts:3"]);
    expect(heritage.relaxed).toBeUndefined();
    const error = ((): QueryError => { try { query.one(); } catch (caught) { return caught as QueryError; } throw new Error("no error"); })();
    expect(error.code).toBe("none");
    expect(error.message).toContain("declarations({\"kind\":\"class\"}): 0 in the 1 module selected; 2 found elsewhere: src/audio/mp3.ts:3, src/video/h264.ts:3");
  });

  it("says when nothing exists elsewhere either", () => {
    const [, step] = engine.query().files("src/gpu/**").declarations({ name: "nothingCalledThis" }).explain().trace;
    expect(step.relaxed?.count).toBe(0);
  });

  it("follows heritage to the base", () => {
    expect(files(engine.query().declarations({ kind: "class" }).heritage("implements"))).toEqual(["src/audio/codec.ts"]);
  });
});

describe("imports and reachability", () => {
  it("reaches modules at any depth, and runtime-only skips type-only imports", () => {
    expect(files(engine.query().files("src/app.ts").reachable())).toEqual(
      ["src/audio/codec.ts", "src/gpu/pass.ts", "src/video/encode.ts", "src/video/h264.ts"]);
    expect(files(engine.query().files("src/app.ts").reachable({ typeOnly: false }))).toEqual(
      ["src/gpu/pass.ts", "src/video/encode.ts", "src/video/h264.ts"]);
  });

  it("separates runtime imports from type-only ones", () => {
    expect(files(engine.query().files("src/video/h264.ts").imports({ typeOnly: false }))).toEqual([]);
    expect(files(engine.query().files("src/video/h264.ts").imports({ typeOnly: true }))).toEqual(["src/audio/codec.ts"]);
  });
});

describe("repository files and module kinds", () => {
  it("lists non-code files, and marks the ones the capture did not read", async () => {
    expect(files(engine.query().repositoryFiles("**/*.md"))).toEqual(["docs/notes.md", "README.md"]);
    const partial = await openFixture(captureFixture((filePath) => /\.(?:ts|rs|json)$/u.test(filePath)));
    expect(partial.query().repositoryFiles("**/*.md").all().items.map(({ attrs }) => attrs?.captured)).toEqual([false, false]);
  });

  it("filters modules by role", () => {
    expect(files(engine.query().files({ kind: "test" }))).toEqual(["crates/render/tests/broken.rs", "src/audio/encode.test.ts"]);
  });

  it("only opens a query", () => {
    expect(() => engine.query().files().repositoryFiles()).toThrow(QueryError);
  });
});

describe("limits a missing family leaves", () => {
  it("keeps a file parse failure scoped to that Rust file", async () => {
    const partial = openEngine(captureFixture(), {
      providers: [typescript({ tsconfig: "tsconfig.json" }), rust({ globs: ["crates/render/src/audio.rs"], parser: await loadParser() })],
    });
    const result = partial.query().declarations({ name: "encodeSpectrum" }).provider("typescript").all();
    expect(result.items).toHaveLength(2);
    expect(result.limits.filter(({ provider }) => provider === "rust")).toEqual([]);
    const failedFile = partial.query().files("crates/render/src/audio.rs").all();
    expect(failedFile.limits.filter(({ kind, location }) => kind === "parse-error" && location?.file === "crates/render/src/audio.rs"))
      .toHaveLength(1);
  });

  it("scopes a failed provider to its own files", async () => {
    const partial = openEngine(captureFixture(), {
      providers: [typescript({ tsconfig: "tsconfig.json" }), unavailable("rust", "no parser here")],
    });
    const scoped = partial.query().files("src/audio/**").declarations({ kind: "function", name: "encodeSpectrum" });
    expect(scoped.one().location.line).toBe(5);
    expect(scoped.all().limits.filter(({ provider }) => provider === "rust")).toEqual([]);
    const rustFiles = partial.query().files("crates/**").declarations({ kind: "function" });
    expect(() => rustFiles.one()).toThrow(/rust collects no module facts/u);
    expect(rustFiles.all().limits.map(({ kind, provider }) => [kind, provider])).toContainEqual(["not-collected", "rust"]);
  });

  it("keeps global call uniqueness uncertain while Rust source files contain gaps", () => {
    expect(() => engine.query().sites({ kind: "call", target: { name: "beginRenderPass" } }).one()).toThrow(/Rust syntax recovery/u);
    expect(engine.query().sites({ kind: "call" }).all().items.filter(({ provider }) => provider === "rust")).toHaveLength(4);
    expect(engine.query().sites().all().limits).toContainEqual(expect.objectContaining({
      detail: expect.stringContaining("rust collects no site facts"), kind: "not-collected", provider: "rust",
    }));
  });
});

describe("the typed query provider", () => {
  it("retains resolved import edges outside its selected source globs as uncaptured limits", () => {
    const partial = openEngine(snapshotFromFiles({
      "src/a.ts": "import { b } from '../shared/b'; export const a = b;",
      "shared/b.ts": "export const b = 1;",
      "tsconfig.json": JSON.stringify({ compilerOptions: { module: "CommonJS", moduleResolution: "Node", target: "ES2022" }, include: ["src/**/*.ts"] }),
    }), { providers: [typescript({ tsconfig: "tsconfig.json", globs: ["src/**/*.ts"] })] });
    const result = partial.query().files("src/a.ts").imports().expect(0);
    expect([result.count, result.ok]).toEqual([0, false]);
    expect(result.limits.some(({ kind, detail }) => kind === "uncaptured" && detail.includes("shared/b.ts"))).toBe(true);
    expect(partial.query().files("src/a.ts").imports({ typeOnly: true }).expect(0).ok).toBe(true);
    expect(partial.query().files("src/a.ts").reachable({ typeOnly: true }).expect(0).ok).toBe(true);
    expect(partial.query().files("src/a.ts").importedBy().expect(0).ok).toBe(true);
  });

  it("does not attach unrelated missing files to a known forward closure", () => {
    const partial = openEngine(createSnapshot({
      files: {
        "src/a.ts": "export const a = 1;",
        "tsconfig.json": JSON.stringify({ compilerOptions: { module: "CommonJS", moduleResolution: "Node", target: "ES2022" }, include: ["src/**/*.ts"] }),
      },
      label: "partial", source: "memory", uncaptured: [{ kind: "file", path: "src/b.ts", reason: "too-large" }],
    }), { providers: [typescript({ tsconfig: "tsconfig.json" })] });
    const result = partial.query().files("src/a.ts").reachable().expect(0);
    expect([result.count, result.ok, result.limits]).toEqual([0, true, []]);
  });

  it("includes uncaptured Rust source files in the provider universe", async () => {
    const fixture = captureFixture();
    const partial = createSnapshot({
      files: fixture.files, label: "partial Rust", root: fixture.root, source: "memory",
      uncaptured: [{ kind: "file", path: "crates/render/src/missing.rs", reason: "too-large" }],
    });
    const engine = openEngine(partial, { providers: [rust({ parser: await loadParser() })] });
    const result = engine.query().files("crates/render/src/missing.rs").expect(0);
    expect([result.count, result.ok]).toEqual([0, false]);
    expect(result.limits.some(({ detail }) => detail.includes("missing.rs was not captured"))).toBe(true);
    const base = engine.query().files({ crate: "base" }).expect(1);
    expect([base.count, base.ok, base.limits]).toEqual([1, true, []]);
    expect(engine.query().files({ crate: "render" }).all().limits.some(({ kind, location }) =>
      kind === "uncaptured" && location?.file === "crates/render/src/missing.rs")).toBe(true);
  });

  it("collects chained calls as separate spans and matches each target to its own span", () => {
    const engine = openEngine(snapshotFromFiles({
      "src/a.ts": "function fn() {} function a() { return fn; } a()();",
      "tsconfig.json": JSON.stringify({ compilerOptions: { module: "CommonJS", moduleResolution: "Node", target: "ES2022" }, include: ["src/**/*.ts"] }),
    }), { providers: [typescript({ tsconfig: "tsconfig.json" })] });
    const allCalls = engine.query().sites({ kind: "call" }).all().items;
    const callsToA = engine.query().sites({ kind: "call", target: { name: "a" } }).all().items;
    expect(allCalls).toHaveLength(2);
    expect(callsToA).toHaveLength(1);
    expect(callsToA[0]?.location.endColumn).toBe(49);
  });

  it("finds nested declarations and explicit import types in the engine provider", () => {
    const engine = openEngine(snapshotFromFiles({
      "src/a.ts": "export function outer() { function inner() {} inner(); } export type T = import(\"./types\").T;",
      "src/types.ts": "export type T = string;",
      "tsconfig.json": JSON.stringify({ compilerOptions: { module: "CommonJS", moduleResolution: "Node", target: "ES2022" }, include: ["src/**/*.ts"] }),
    }), { providers: [typescript({ tsconfig: "tsconfig.json" })] });
    expect(engine.query().files("src/a.ts").declarations({ name: "inner" }).one().qualifiedName).toBe("outer.inner");
    expect(engine.query().files("src/a.ts").imports({ typeOnly: true }).all().items).toHaveLength(1);
    expect(engine.query().files("src/a.ts").sites({ kind: "call", target: { name: "inner" } }).targets().one().qualifiedName).toBe("outer.inner");
  });

  it("supports JavaScript-only directories with an allowJs tsconfig", async () => {
    await withFixtureDirectory({
      "src/main.js": "export function main() { return 1; }",
      "tsconfig.json": JSON.stringify({ compilerOptions: { allowJs: true, checkJs: true, module: "CommonJS", moduleResolution: "Node", target: "ES2022" }, include: ["src/**/*.js"] }),
    }, async ({ rootDirectory }) => {
      const { engine } = await openInput(parseFlags(["--dir", rootDirectory], INPUT_FLAGS, []));
      expect(engine.query().files("**/*.js").declarations({ name: "main" }).one().name).toBe("main");
    });
  });

  it("queries WGSL function declarations through the typed engine", async () => {
    await withFixtureDirectory({ "shaders/clean.wgsl": "fn clean() {}" }, async ({ rootDirectory }) => {
      const { engine, snapshot } = await openInput(parseFlags(["--dir", rootDirectory], INPUT_FLAGS, []));
      expect(snapshot.files["shaders/clean.wgsl"]).toBe("fn clean() {}");
      const declarations = engine.query().files("shaders/clean.wgsl").declarations({ kind: "function" });
      const result = declarations.expect(1);
      expect([declarations.one().name, result.count, result.ok, result.limits.some(({ provider, kind }) => provider === "wgsl" && kind === "not-collected")])
        .toEqual(["clean", 1, true, false]);
    });
  });

  it("normalises extension facts into entities queryable by the shared builder", () => {
    const colorKey = defineFactKey<{ file: string; line: number; color: string }>("color-facts");
    const colors: FactQuery<{ file: string; line: number; color: string }> = {
      key: colorKey, collect: () => [{ color: "red", file: "src/a.ts", line: 1 }],
    };
    const extension = engineExtension(colors, (facts) => ({
        entities: facts.map(({ color, file, line }) => ({
          attrs: { color }, certainty: "syntax", id: `color:${file}:${line}`, kind: "extension", location: { column: 1, file, line },
          name: "color", provider: "typescript", subkind: "extension",
        })),
        families: ["extension"], relations: [],
      }));
    const engine = openEngine(snapshotFromFiles({
      "src/a.ts": "export const a = 1;",
      "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022" }, include: ["src/**/*.ts"] }),
    }), { providers: [typescript({ tsconfig: "tsconfig.json", extensions: [extension] })] });
    expect(engine.facts(colorKey)).toEqual([{ color: "red", file: "src/a.ts", line: 1 }]);
    expect(engine.query().extensions({ name: "color" }).where({ attrs: { color: "red" } }).one().attrs).toEqual({ color: "red" });
    expect(engine.query().files("src/a.ts").declarations().all().items).toHaveLength(1);
  });

  it("preserves provider-level limits from an extension normaliser without tainting ordinary queries", () => {
    const key = defineFactKey<string>("limited-extension-facts");
    const extension = engineExtension({ key, collect: () => [] }, () => ({
      entities: [], families: ["extension"], relations: [],
      limits: [{ detail: "extension input was not captured", kind: "uncaptured", provider: "typescript" }],
    }));
    const engine = openEngine(snapshotFromFiles({
      "src/a.ts": "export const a = 1;",
      "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022" }, include: ["src/**/*.ts"] }),
    }), { providers: [typescript({ tsconfig: "tsconfig.json", extensions: [extension] })] });
    const result = engine.query().extensions().expect(0);
    expect([result.count, result.ok, result.limits.map(({ detail }) => detail)]).toEqual([0, false, ["extension input was not captured"]]);
    const narrowedExt = engine.query().files("src/a.ts").extensions().expect(0);
    expect([narrowedExt.count, narrowedExt.ok]).toEqual([0, false]);
    const filesQuery = engine.query().files("src/**").expect(1);
    expect([filesQuery.count, filesQuery.ok, filesQuery.limits]).toEqual([1, true, []]);
    const declarationsQuery = engine.query().files("src/a.ts").declarations().expect(1);
    expect([declarationsQuery.count, declarationsQuery.ok, declarationsQuery.limits]).toEqual([1, true, []]);
  });

  it("keeps raw fact queries available from both providers", async () => {
    const key = defineFactKey<string>("raw-facts");
    const raw: FactQuery<string> = { key, collect: () => ["raw"] };
    const providers = [typescript({ tsconfig: "tsconfig.json", extensions: [raw] }), rust({ parser: await loadParser(), extensions: [raw] })];
    const partial = openEngine(captureFixture(), { providers });
    expect(partial.facts(key)).toEqual(["raw", "raw"]);
    const trees = partial.facts(sourceTreeFactsKey).map(({ modules }) => modules.map(({ filePath }) => filePath));
    expect(trees).toEqual(expect.arrayContaining([
      expect.arrayContaining(["src/audio/encode.ts"]),
      expect.arrayContaining(["crates/render/src/audio.rs"]),
    ]));
    expect(files(partial.query().files("src/**"))).toContain("src/audio/encode.ts");
    expect(files(partial.query().files("crates/**"))).toContain("crates/render/src/audio.rs");
  });
});
