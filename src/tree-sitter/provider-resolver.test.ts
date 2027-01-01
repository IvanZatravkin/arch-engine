import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "@jest/globals";
import { Language } from "web-tree-sitter";

import { SOURCE_SELECTION_VERSION } from "../core/source-globs";
import { createMemoryStoreCache, openEngine } from "../engine";
import { canonicalConfigKey, storeCacheKey, type CachedStorePayload } from "../engine/cache";
import { excluded } from "../engine/provider";
import { createSnapshot, SnapshotFileSystem, snapshotFromFiles } from "../snapshot";
import { STORE_CACHE_VERSION } from "../snapshot/store-cache";
import {
  GO_TREE_SITTER_TABLE, PYTHON_TREE_SITTER_TABLE, RUBY_TREE_SITTER_TABLE,
  createTreeSitterProvider, grammarWasmPath, loadTreeSitterLanguage, treeSitterFactsKey,
} from "./index";
import type { TreeSitterScopeResolver, TreeSitterScopeResolverInput, TreeSitterTableRow } from "./types";

const loadFromDisk = (wasmPath: string) => Language.load(readFileSync(wasmPath));
const loadRuntime = (row: TreeSitterTableRow) => loadTreeSitterLanguage(row, {
  loadLanguage: loadFromDisk,
  wasmPath: grammarWasmPath(row.language.id),
});

let pythonRuntime: Awaited<ReturnType<typeof loadRuntime>>;
let goRuntime: Awaited<ReturnType<typeof loadRuntime>>;
let rubyRuntime: Awaited<ReturnType<typeof loadRuntime>>;

beforeAll(async () => {
  pythonRuntime = await loadRuntime(PYTHON_TREE_SITTER_TABLE);
  goRuntime = await loadRuntime(GO_TREE_SITTER_TABLE);
  rubyRuntime = await loadRuntime(RUBY_TREE_SITTER_TABLE);
});

describe("tree-sitter scope resolver hook", () => {
  it("extracts before tree deletion and normalises resolver relations and parse-error families", () => {
    const deletedRoots = new WeakSet<object>();
    let deleted = 0;
    const parser = {
      parse(source: string) {
        const tree = pythonRuntime.parser.parse(source);
        if (tree === null) return null;
        const root = tree.rootNode;
        const originalDelete = tree.delete.bind(tree);
        tree.delete = () => {
          deletedRoots.add(root);
          deleted += 1;
          originalDelete();
        };
        return tree;
      },
    };
    const received: TreeSitterScopeResolverInput[] = [];
    const resolver: TreeSitterScopeResolver = {
      version: "test-v1",
      collectedFamilies: ["imports", "relation:calls"],
      extract(rootNode, file, source) {
        expect(deletedRoots.has(rootNode)).toBe(false);
        return { file, nodeType: rootNode.type, sourceLength: source.length };
      },
      resolve(input) {
        received.push(input);
        const importSite = input.entities.find(({ kind, subkind }) => kind === "site" && subkind === "import")!;
        const callSite = input.entities.find(({ kind, subkind }) => kind === "site" && subkind === "call")!;
        const targetModule = input.modulesByFile.get("lib.py")!;
        const target = input.entities.find(({ kind, name }) => kind === "declaration" && name === "target")!;
        return {
          collected: ["resolver-output"],
          relations: [
            {
              certainty: "syntax", from: importSite.id, kind: "imports", location: importSite.location,
              provider: input.provider, resolved: true, to: targetModule.id,
            },
            {
              certainty: "syntax", from: callSite.id, kind: "calls", location: callSite.location,
              provider: input.provider, resolved: true, to: target.id,
            },
          ],
        };
      },
    };
    const row = { ...PYTHON_TREE_SITTER_TABLE, resolver };
    const provider = createTreeSitterProvider(row, { runtime: { ...pythonRuntime, parser } });
    const snapshot = snapshotFromFiles({
      "main.py": "import lib\nlib.target()\n",
      "lib.py": "def target(): return None\n",
      "broken.py": "class Broken(\n",
    });

    const output = provider.collect(new SnapshotFileSystem(snapshot)).output;
    const [input] = received;
    expect(deleted).toBe(3);
    expect(input?.provider).toBe("python");
    expect(input?.files).toEqual(snapshot.files);
    expect(input?.fileFacts.map(({ file, resolverData }) => [file, JSON.parse(JSON.stringify(resolverData) ?? "null")]))
      .toEqual(Object.entries(snapshot.files).sort(([left], [right]) => left.localeCompare(right)).map(([file, source]) => [
        file, { file, nodeType: "module", sourceLength: source.length },
      ]));
    expect(input?.entities.some(({ kind, subkind }) => kind === "site" && subkind === "call")).toBe(true);
    expect(input?.modulesByFile.has("lib.py")).toBe(true);
    expect(output.relations.filter(({ kind }) => kind === "imports" || kind === "calls").map(({ kind, certainty }) => [kind, certainty]))
      .toEqual([["imports", "syntax"], ["calls", "syntax"]]);
    expect([...output.collected]).toEqual(expect.arrayContaining(["imports", "relation:calls", "resolver-output"]));
    const parseError = output.limits.find(({ kind, location }) => kind === "parse-error" && location?.file === "broken.py")!;
    expect(output.limitFamilies?.get(parseError)).toEqual(expect.arrayContaining(["imports", "relation:calls"]));
  });

  it("versions resolver caches and leaves Go and Ruby imports and calls uncollected", () => {
    const resolver = (version: string): TreeSitterScopeResolver => ({
      version,
      collectedFamilies: [],
      extract: () => ({}),
      resolve: () => ({ collected: [], relations: [] }),
    });
    const pythonBase = createTreeSitterProvider(PYTHON_TREE_SITTER_TABLE, { runtime: pythonRuntime });
    const pythonV1 = createTreeSitterProvider({ ...PYTHON_TREE_SITTER_TABLE, resolver: resolver("v1") }, { runtime: pythonRuntime });
    const pythonV2 = createTreeSitterProvider({ ...PYTHON_TREE_SITTER_TABLE, resolver: resolver("v2") }, { runtime: pythonRuntime });
    expect(pythonBase.configKey).not.toBe(pythonV1.configKey);
    expect(pythonV1.configKey).not.toBe(pythonV2.configKey);

    const go = createTreeSitterProvider(GO_TREE_SITTER_TABLE, { runtime: goRuntime });
    const ruby = createTreeSitterProvider(RUBY_TREE_SITTER_TABLE, { runtime: rubyRuntime });
    expect(go.configKey).toBe(canonicalConfigKey({
      excludedDirectories: excluded, globs: GO_TREE_SITTER_TABLE.language.sourceGlobs,
      id: `go:${goRuntime.grammarSha256}:${goRuntime.querySha256}:v3`,
      selectionVersion: SOURCE_SELECTION_VERSION,
    }));
    expect(ruby.configKey).toBe(canonicalConfigKey({
      excludedDirectories: excluded, globs: RUBY_TREE_SITTER_TABLE.language.sourceGlobs,
      id: `ruby:${rubyRuntime.grammarSha256}:${rubyRuntime.querySha256}:v1`,
      selectionVersion: SOURCE_SELECTION_VERSION,
    }));
    expect(createTreeSitterProvider(PYTHON_TREE_SITTER_TABLE, { runtime: pythonRuntime }).configKey).toBe(canonicalConfigKey({
      excludedDirectories: excluded, globs: PYTHON_TREE_SITTER_TABLE.language.sourceGlobs,
      id: `python:${pythonRuntime.grammarSha256}:${pythonRuntime.querySha256}:v2:${PYTHON_TREE_SITTER_TABLE.resolver?.version ?? ""}`,
      selectionVersion: SOURCE_SELECTION_VERSION,
    }));
    const engine = openEngine(snapshotFromFiles({
      "main.go": "package main\nfunc run() {}\n",
      "main.rb": "def run; end\n",
    }), { cache: false, providers: [go, ruby] });
    expect(engine.facts(treeSitterFactsKey(GO_TREE_SITTER_TABLE.factsKey)).every((facts) => !Object.hasOwn(facts, "resolverData"))).toBe(true);
    expect(engine.facts(treeSitterFactsKey(RUBY_TREE_SITTER_TABLE.factsKey)).every((facts) => !Object.hasOwn(facts, "resolverData"))).toBe(true);
    for (const [file, provider] of [["main.go", "go"], ["main.rb", "ruby"]] as const) {
      const imports = engine.query().files(file).imports().all();
      const calls = engine.query().files(file).sites({ kind: "call" }).targets({ kind: "calls" }).all();
      expect(imports.limits.some(({ kind, provider: owner }) => kind === "not-collected" && owner === provider)).toBe(true);
      expect(calls.limits.some(({ kind, provider: owner }) => kind === "not-collected" && owner === provider)).toBe(true);
    }
  });

  it("misses a Python cache with the old key when an omitted root file is now in scope", () => {
    const snapshot = createSnapshot({
      files: {}, label: "tree-sitter-selection-cache", source: "memory",
      uncaptured: [{ kind: "file", path: "main.py", reason: "not-selected" }],
    });
    const provider = createTreeSitterProvider(PYTHON_TREE_SITTER_TABLE, {
      excludedDirectories: ["."], runtime: pythonRuntime,
    });
    const provenance = new SnapshotFileSystem(snapshot).provenance;
    const previousConfig = JSON.parse(provider.configKey!) as Record<string, unknown>;
    delete previousConfig.selectionVersion;
    const oldProvider = { ...provider, configKey: JSON.stringify(previousConfig) };
    const oldKey = storeCacheKey(provenance, [oldProvider])!;
    const cache = createMemoryStoreCache();
    const stale: CachedStorePayload = {
      catalogs: [], key: oldKey,
      outputs: [{
        collected: ["declaration", "module"], entities: [], limits: [], provider: "python", relations: [], universe: [],
      }],
      v: STORE_CACHE_VERSION,
    };
    cache.set(oldKey, stale);

    expect(storeCacheKey(provenance, [provider])).not.toBe(oldKey);
    const result = openEngine(snapshot, { cache, providers: [provider] }).query().files("main.py").expect(0);
    expect([result.count, result.ok, result.limits.map(({ kind, provider: owner, location }) => [kind, owner, location?.file])])
      .toEqual([0, false, [["uncaptured", "python", "main.py"]]]);
  });

  it("filters exported Go and Python declarations while Ruby remains not collected", () => {
    const providers = [
      createTreeSitterProvider(GO_TREE_SITTER_TABLE, { runtime: goRuntime }),
      createTreeSitterProvider(PYTHON_TREE_SITTER_TABLE, { runtime: pythonRuntime }),
      createTreeSitterProvider(RUBY_TREE_SITTER_TABLE, { runtime: rubyRuntime }),
    ];
    const engine = openEngine(snapshotFromFiles({
      "main.go": "package main\ntype Visible struct{}\ntype hidden struct{}\n",
      "main.py": "def visible(): pass\ndef _hidden(): pass\n",
      "main.rb": "class Visible; end\nclass Hidden; end\n",
    }), { cache: false, providers });
    const exported = engine.query().declarations({ exported: true }).all();
    const unexported = engine.query().declarations({ exported: false }).all();
    expect(exported.items.filter(({ provider }) => provider === "go").map(({ name }) => name)).toEqual(["Visible"]);
    expect(exported.items.filter(({ provider }) => provider === "python").map(({ name }) => name)).toEqual(["visible"]);
    expect(unexported.items.filter(({ provider }) => provider === "go").map(({ name }) => name)).toEqual(["hidden"]);
    expect(unexported.items.filter(({ provider }) => provider === "python").map(({ name }) => name)).toEqual(["_hidden"]);
    expect(exported.limits).toContainEqual(expect.objectContaining({ kind: "not-collected", provider: "ruby" }));
    expect(unexported.limits).toContainEqual(expect.objectContaining({ kind: "not-collected", provider: "ruby" }));
  });
});
