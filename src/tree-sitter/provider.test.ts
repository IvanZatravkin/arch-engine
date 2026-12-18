import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "@jest/globals";
import { Language } from "web-tree-sitter";

import {
  LANGUAGE_REGISTRY, allSourceExtensions, getLanguage, knownLanguageIds,
  languageForPath, treeSitterLanguageEntries,
} from "../languages";
import { createMemoryStoreCache, openEngine, typescript, unavailable } from "../engine";
import { ProviderUnavailable } from "../engine/open";
import { createSnapshot, snapshotFromFiles } from "../snapshot";
import {
  PYTHON_TREE_SITTER_TABLE, clearTreeSitterRuntimeCache, createTreeSitterProvider,
  grammarWasmPath, loadTreeSitterLanguage,
} from "../tree-sitter";

const pythonWasmPath = grammarWasmPath("python");
// Jest runs in a VM context without --experimental-vm-modules, blocking web-tree-sitter's internal dynamic import("fs/promises").
const loadFromDisk = (wasmPath: string) => Language.load(readFileSync(wasmPath));
let pythonRuntime: Awaited<ReturnType<typeof loadTreeSitterLanguage>>;

beforeAll(async () => {
  pythonRuntime = await loadTreeSitterLanguage(PYTHON_TREE_SITTER_TABLE, { loadLanguage: loadFromDisk, wasmPath: pythonWasmPath });
});

describe("language registry", () => {
  it("lists 7 active collectors and 18 text-only languages excluding data/prose", () => {
    const active = LANGUAGE_REGISTRY.filter(({ collector }) => collector !== "none");
    const textOnly = LANGUAGE_REGISTRY.filter(({ collector }) => collector === "none");
    expect(active.map(({ id }) => id)).toEqual(["typescript", "rust", "wgsl", "yaml", "python", "go", "ruby"]);
    expect(textOnly).toHaveLength(18);
    expect(getLanguage("ruby")?.bareCallsAmbiguous).toBe(true);
    expect(treeSitterLanguageEntries().map(({ id }) => id)).toEqual(["python", "go", "ruby"]);
    expect(knownLanguageIds()).toHaveLength(25);
    for (const ext of ["json", "toml", "md", "txt"]) expect(allSourceExtensions()).not.toContain(ext);
    expect(languageForPath("src/Main.java")?.id).toBe("java");
    expect(languageForPath("README.md")).toBeUndefined();
    expect(grammarWasmPath("python")).toMatch(/tree-sitter-python\.wasm$/u);
  });
});

describe("tree-sitter provider failure paths and lifecycle", () => {
  it("reports missing wasm and corrupt wasm / ABI mismatch as distinct ProviderUnavailable errors", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "ts-wasm-fail-"));
    try {
      const missingPath = path.join(dir, "missing.wasm");
      const corruptPath = path.join(dir, "corrupt.wasm");
      writeFileSync(corruptPath, "not-valid-wasm");

      let missingError: unknown;
      try { await loadTreeSitterLanguage(PYTHON_TREE_SITTER_TABLE, { loadLanguage: loadFromDisk, wasmPath: missingPath }); } catch (e) { missingError = e; }
      let corruptError: unknown;
      try { await loadTreeSitterLanguage(PYTHON_TREE_SITTER_TABLE, { loadLanguage: loadFromDisk, wasmPath: corruptPath }); } catch (e) { corruptError = e; }
      let abiError: unknown;
      try {
        await loadTreeSitterLanguage(PYTHON_TREE_SITTER_TABLE, {
          loadLanguage: loadFromDisk,
          parser: { parse: () => null, setLanguage: () => { throw new Error("Incompatible language version 99"); } },
          wasmPath: pythonWasmPath,
        });
      } catch (e) { abiError = e; }

      expect(missingError).toBeInstanceOf(ProviderUnavailable);
      expect(corruptError).toBeInstanceOf(ProviderUnavailable);
      expect(abiError).toBeInstanceOf(ProviderUnavailable);
      expect((missingError as Error).message).not.toBe((corruptError as Error).message);
      expect((abiError as Error).message).toMatch(/ABI/u);

      const snapshot = snapshotFromFiles({
        "src/app.py": "def run(): pass\n",
        "src/ok.ts": "export const ok = 1;\n",
        "tsconfig.json": JSON.stringify({ compilerOptions: { noLib: true } }),
      });
      const engine = openEngine(snapshot, {
        cache: false,
        providers: [typescript({ tsconfig: "tsconfig.json" }), unavailable("python", (missingError as Error).message)],
      });
      const py = engine.query().files("**/*.py").declarations().expect(0);
      expect([py.ok, py.limits.some(({ kind }) => kind === "not-collected")]).toEqual([false, true]);
      expect(engine.query().files("**/*.ts").declarations({ name: "ok" }).expect(1).ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports runtime init failure and query compile errors as ProviderUnavailable", async () => {
    await expect(loadTreeSitterLanguage(PYTHON_TREE_SITTER_TABLE, {
      init: async () => { throw new Error("wasm runtime unavailable"); },
      loadLanguage: loadFromDisk,
      wasmPath: pythonWasmPath,
    })).rejects.toThrow(/runtime/iu);

    const brokenRow = { ...PYTHON_TREE_SITTER_TABLE, query: "(no_such_node_kind) @name" };
    await expect(loadTreeSitterLanguage(brokenRow, { loadLanguage: loadFromDisk, wasmPath: pythonWasmPath })).rejects.toThrow(/compile/iu);
  });

  it("records parse-error when parse() returns null or hasError is true, scoped to the broken file", () => {
    const nullRuntime = { ...pythonRuntime, parser: { parse: () => null } };
    const nullEngine = openEngine(snapshotFromFiles({ "a.py": "def ok(): pass\n" }), {
      cache: false, providers: [createTreeSitterProvider(PYTHON_TREE_SITTER_TABLE, { runtime: nullRuntime })],
    });
    const nullCheck = nullEngine.query().files("a.py").declarations().expect(0);
    expect([nullCheck.ok, nullCheck.limits[0]?.kind]).toEqual([false, "parse-error"]);

    const mixedEngine = openEngine(snapshotFromFiles({
      "broken.py": "def observed():\n    return 1\nclass Broken(\n",
      "clean.py": "def clean(): return 1\n",
    }), {
      cache: false, providers: [createTreeSitterProvider(PYTHON_TREE_SITTER_TABLE, { runtime: pythonRuntime })],
    });
    const broken = mixedEngine.query().files("broken.py").declarations().all();
    expect(broken.items.map(({ name }) => name)).toEqual(["observed"]);
    expect(broken.limits).toEqual([
      expect.objectContaining({ kind: "parse-error", location: { file: "broken.py" }, provider: "python" }),
    ]);
    expect(mixedEngine.query().files("clean.py").declarations({ name: "clean" }).expect(1).ok).toBe(true);
  });

  it("deletes every syntax tree in finally and reuses one cached Parser per language", async () => {
    clearTreeSitterRuntimeCache();
    const first = await loadTreeSitterLanguage(PYTHON_TREE_SITTER_TABLE, { loadLanguage: loadFromDisk, wasmPath: pythonWasmPath });
    const second = await loadTreeSitterLanguage(PYTHON_TREE_SITTER_TABLE, { loadLanguage: loadFromDisk, wasmPath: pythonWasmPath });
    expect(first.parser).toBe(second.parser);

    let deleted = 0;
    const wrappedParser = {
      parse(source: string) {
        const tree = first.parser.parse(source);
        if (tree === null) return null;
        const originalDelete = tree.delete.bind(tree);
        tree.delete = () => { deleted += 1; originalDelete(); };
        return tree;
      },
    };
    openEngine(snapshotFromFiles({ "a.py": "def a(): pass\n", "b.py": "def b(): pass\n" }), {
      cache: false, providers: [createTreeSitterProvider(PYTHON_TREE_SITTER_TABLE, { runtime: { ...first, parser: wrappedParser } })],
    });
    expect(deleted).toBe(2);

    const throwingRuntime = {
      ...first,
      parser: wrappedParser,
      query: { matches: () => { throw new Error("match failure"); } },
    };
    const failed = openEngine(snapshotFromFiles({ "a.py": "def a(): pass\n" }), {
      cache: false, providers: [createTreeSitterProvider(PYTHON_TREE_SITTER_TABLE, { runtime: throwingRuntime })],
    });
    expect(deleted).toBe(3);
    expect(failed.query().files("a.py").declarations().expect(0).limits.map(({ kind }) => kind)).toContain("parse-error");
  });

  it("keeps uncaptured .py files visible and updates cache keys when grammar or query sha changes", () => {
    const snap = createSnapshot({
      files: { "a.py": "def a(): pass\n" }, label: "uncaptured", source: "memory",
      uncaptured: [{ kind: "file", path: "b.py", reason: "too-large" }],
    });
    const engine = openEngine(snap, {
      cache: false, providers: [createTreeSitterProvider(PYTHON_TREE_SITTER_TABLE, { runtime: pythonRuntime })],
    });
    expect(engine.query().files("b.py").declarations().expect(0).ok).toBe(false);
    expect(engine.query().files("a.py").declarations({ name: "a" }).expect(1).ok).toBe(true);

    let parses = 0;
    const counted = { ...pythonRuntime, parser: { parse: (s: string) => { parses += 1; return pythonRuntime.parser.parse(s); } } };
    const cache = createMemoryStoreCache();
    const p1 = createTreeSitterProvider(PYTHON_TREE_SITTER_TABLE, { runtime: counted });
    const pQueryDiff = createTreeSitterProvider(PYTHON_TREE_SITTER_TABLE, { runtime: { ...counted, querySha256: "other-query" } });
    const pGrammarDiff = createTreeSitterProvider(PYTHON_TREE_SITTER_TABLE, { runtime: { ...counted, grammarSha256: "other-grammar" } });
    expect(p1.configKey).not.toBe(pQueryDiff.configKey);
    expect(p1.configKey).not.toBe(pGrammarDiff.configKey);

    openEngine(snap, { cache, providers: [p1] });
    openEngine(snap, { cache, providers: [p1] });
    expect(parses).toBe(1);
    openEngine(snap, { cache, providers: [pQueryDiff] });
    expect(parses).toBe(2);
    openEngine(snap, { cache, providers: [pGrammarDiff] });
    expect(parses).toBe(3);
  });

  it("keeps listed languages with collector 'none' as non-silent-zero without tainting active languages", () => {
    const snapshot = snapshotFromFiles({
      "src/Main.java": "class Main {}\n",
      "src/app.py": "def run(): return 1\n",
      "src/ok.ts": "export const ok = 1;\n",
      "tsconfig.json": JSON.stringify({ compilerOptions: { noLib: true } }),
    });
    const engine = openEngine(snapshot, {
      cache: false,
      providers: [
        typescript({ tsconfig: "tsconfig.json" }),
        createTreeSitterProvider(PYTHON_TREE_SITTER_TABLE, { runtime: pythonRuntime }),
        unavailable("java", "Java files exist but no grammar is installed"),
      ],
    });
    const javaResult = engine.query().files("**/*.java").declarations().expect(0);
    expect([javaResult.ok, javaResult.limits.some(({ kind }) => kind === "not-collected")]).toEqual([false, true]);
    expect(engine.query().files("**/*.py").declarations({ name: "run" }).expect(1).ok).toBe(true);
    expect(engine.query().files("**/*.ts").declarations({ name: "ok" }).expect(1).ok).toBe(true);

    expect(engine.query().files("src/app.py").imports().expect(0).ok).toBe(true);
    expect(engine.query().files("src/app.py").sites({ kind: "call" }).targets({ kind: "calls" }).expect(0).ok).toBe(true);

    const unknownProvider = unavailable("unregistered-lang", "No provider registered");
    expect(unknownProvider.sourceGlobs).toEqual([]);
    expect(() => openEngine(snapshot, { cache: false, providers: [unknownProvider] })).not.toThrow();
  });
});
