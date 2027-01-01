/** Purpose: A graph and any later proofs share the compiler for exactly one captured side. */
import { describe, expect, it, jest } from "@jest/globals";

import { defineFactKey, requireQuerySession, sourceTreeFactsKey, type QuerySession, type ReviewSourceTree } from "../querying";
import { createSnapshot, SnapshotFileSystem, snapshotFromFiles } from "../snapshot";
import { loadTs7Libraries } from "../snapshot/ts7-libraries";
import {
  createMemoryStoreCache, engineExtension, openEngine, readLimits, typescript, withTypeScriptScope,
  yaml, yamlFactsKey, type TypeScriptScope,
} from "./index";

const filesOf = (config = "{}") => new SnapshotFileSystem(snapshotFromFiles({
  "tsconfig.json": config, "src/app.ts": "export const app = 1;", "src/data.yaml": "answer: 42",
  "extra/helper.ts": "export const helper = 2;", "extra/other.ts": "export const other = 3;",
}));

describe("scoped report provider", () => {
  it("shares the cold collection and defers reopening until the first proof on a graph hit", () => {
    const files = filesOf();
    const cache = createMemoryStoreCache();
    const prepare = jest.fn(() => []);
    const key = defineFactKey<string>("scope-test");
    let collected: QuerySession | undefined;
    const extension = engineExtension({
      key, cacheKey: "one",
      collect(context) {
        collected = requireQuerySession(context);
        return context.sourceModules.map(({ filePath }) => filePath);
      },
    }, () => ({ families: [], entities: [], relations: [] }), "one", prepare);
    const options = { extensions: [extension], globs: ["src/**/*.ts"], extraRoots: ["extra/helper.ts"] };
    const cold = withTypeScriptScope(files, options, ({ provider, query }) => {
      expect(provider.configKey).toBeDefined();
      expect(provider.configKey).not.toBe(typescript({ ...options, mode: "review" }).configKey);
      expect(prepare).not.toHaveBeenCalled();
      const engine = openEngine(files, { providers: [provider], cache });
      expect(engine.facts(key)).toEqual(["src/app.ts"]);
      expect(query()).toBe(collected);
      expect(query().sourceFor("extra/helper.ts")).toBeDefined();
      expect(query().sourceFor("extra/other.ts")).toBeUndefined();
      expect(prepare).toHaveBeenCalledTimes(1);
      return provider.configKey;
    });
    expect(() => collected!.sourceFor("src/app.ts")).toThrow("closed");
    withTypeScriptScope(files, options, ({ provider }) => {
      expect(openEngine(files, { providers: [provider], cache }).facts(key)).toEqual(["src/app.ts"]);
      expect(prepare).toHaveBeenCalledTimes(1);
    });
    withTypeScriptScope(files, options, ({ provider, query }) => {
      expect(openEngine(files, { providers: [provider], cache }).facts(key)).toEqual(["src/app.ts"]);
      expect(prepare).toHaveBeenCalledTimes(1);
      const live = query();
      expect(live).not.toBe(collected);
      expect(query()).toBe(live);
      expect(prepare).toHaveBeenCalledTimes(2);
    });
    withTypeScriptScope(files, { ...options, extraRoots: [] }, ({ provider }) => expect(provider.configKey).not.toBe(cold));
  });

  it("distinguishes captured config membership from selected, omitted and support files", () => {
    const files = filesOf(JSON.stringify({ files: ["extra/other.ts", "missing.ts", "../outside.ts"] }));
    const options = { globs: ["src/**/*.ts"], extraRoots: ["extra/helper.ts"] };
    withTypeScriptScope(files, options, ({ query }) => {
      const session = query();
      expect(session.configuredFiles).toEqual(["extra/other.ts"]);
      expect(Object.isFrozen(session.configuredFiles)).toBe(true);
      expect(session.sourceFor("extra/other.ts")).toBeUndefined();
      expect(session.sourceFor("src/app.ts")).toBeDefined();
      expect(session.sourceFor("extra/helper.ts")).toBeDefined();
    });
    const invalid = filesOf(JSON.stringify({ extends: "/outside/base.json", include: ["src/**/*.ts"] }));
    expect(() => withTypeScriptScope(invalid, options, ({ query }) => query().configuredFiles)).toThrow("TS5083");
  });

  it("rejects a foreign capture before a cache lookup and revokes escaped methods on all exits", () => {
    const files = filesOf();
    const cache = createMemoryStoreCache();
    const get = jest.spyOn(cache, "get");
    let saved: TypeScriptScope;
    let session: QuerySession;
    expect(() => withTypeScriptScope(files, {}, (scope) => {
      saved = scope;
      const other = new SnapshotFileSystem(files.snapshot);
      expect(() => scope.provider.collect(other)).toThrow("different capture");
      expect(() => openEngine(other, { providers: [{ ...scope.provider }], cache })).toThrow("different capture");
      expect(get).not.toHaveBeenCalled();
      session = scope.query();
      throw new Error("proof interrupted");
    })).toThrow("proof interrupted");
    expect(() => saved!.query()).toThrow("closed");
    expect(() => saved!.provider.collect(files)).toThrow("closed");
    expect(() => openEngine(files, { providers: [saved!.provider], cache })).toThrow("closed");
    expect(() => session!.symbols([])).toThrow("closed");
    expect(() => withTypeScriptScope(files, {}, ({ query }) => {
      session = query();
      return Promise.resolve(0);
    })).toThrow("synchronous");
    expect(() => session!.sourceFor("src/app.ts")).toThrow("closed");
  });

  it("leaves YAML evidence available after a config failure and remembers the same error", () => {
    const files = filesOf("{ \"compilerOptions\": { \"strict\": true ");
    const cache = createMemoryStoreCache();
    const set = jest.spyOn(cache, "set");
    withTypeScriptScope(files, {}, ({ query, provider }) => {
      const engine = openEngine(files, { cache, providers: [provider, yaml()] });
      expect(readLimits(engine, "typescript")).toMatchObject([{ kind: "parse-error", detail: expect.stringContaining("Invalid TypeScript config") }]);
      expect(engine.facts(sourceTreeFactsKey)).toEqual([]);
      expect(engine.facts(yamlFactsKey)[0].file).toBe("src/data.yaml");
      const thrown = () => {
        try { query(); } catch (error) { return error; }
        throw new Error("Config failure expected");
      };
      expect(thrown()).toBe(thrown());
      expect(set).not.toHaveBeenCalled();
    });
    const missing = new SnapshotFileSystem(snapshotFromFiles({ "src/app.ts": "export {};" }));
    expect(() => withTypeScriptScope(missing, {}, ({ query }) => query())).toThrow("not captured");
  });

  it("does not retry a transient compiler failure or reuse its empty graph on recovery", () => {
    const libraries = loadTs7Libraries();
    let broken = true;
    let attempts = 0;
    try {
      jest.isolateModules(() => {
        jest.doMock("../snapshot/ts7-libraries", () => ({
          loadTs7Libraries() {
            attempts++;
            if (broken && attempts > 1) throw new Error("Missing compiler");
            return libraries;
          },
        }));
        const engine = require("./index") as typeof import("./index");
        const snapshot = require("../snapshot") as typeof import("../snapshot");
        const files = new snapshot.SnapshotFileSystem(filesOf().snapshot);
        const cache = engine.createMemoryStoreCache();
        const set = jest.spyOn(cache, "set");
        engine.withTypeScriptScope(files, {}, ({ provider, query }) => {
          const partial = engine.openEngine(files, { cache, providers: [provider, engine.yaml()] });
          expect(engine.readLimits(partial, "typescript")[0].detail).toContain("Missing compiler");
          expect(partial.facts(engine.yamlFactsKey)).toHaveLength(1);
          expect(query).toThrow("Missing compiler");
          expect(attempts).toBe(2);
          expect(set).not.toHaveBeenCalled();
        });
        broken = false;
        engine.withTypeScriptScope(files, {}, ({ provider, query }) => {
          const healthy = engine.openEngine(files, { cache, providers: [provider, engine.yaml()] });
          expect(healthy.query().declarations({ name: "app" }).one().name).toBe("app");
          expect(query().sourceFor("src/app.ts")).toBeDefined();
          expect(set).toHaveBeenCalledTimes(1);
        });
      });
    } finally {
      jest.dontMock("../snapshot/ts7-libraries");
    }
  });

  it("applies exclusion and provenance to the real extension input, including links and support paths", () => {
    const snapshot = createSnapshot({
      label: "scoped provider", source: "memory",
      files: {
        "src/app.ts": "import './link'; export const app = 1;", "hidden/one.ts": "export const secret = 2;",
        "public/index.ts": "export const api = 3;", "support.d.ts": "declare const helper: number;",
      },
      links: { "src/link.ts": "hidden/one.ts" },
      uncaptured: [
        { kind: "file", path: "hidden/lost.ts", reason: "too-large" },
        { kind: "file", path: "public/lost.ts", reason: "too-large" },
      ],
    });
    const files = new SnapshotFileSystem(snapshot);
    const key = defineFactKey<string>("scoped-test");
    const extension = engineExtension({
      key,
      collect(context) {
        const selected = context.files;
        const session = requireQuerySession(context);
        expect(selected.provenance.limits.map(({ path }) => path)).toEqual(["public/lost.ts"]);
        expect(selected.realpath("src/link.ts")).toBe(selected.absolute("src/link.ts"));
        expect(selected.readFile("hidden/one.ts")).toBeUndefined();
        expect(selected.readDirectory("hidden")).toEqual([]);
        expect(selected.listFiles()).not.toContain("src/link.ts");
        expect(selected.fileExists("hidden/one.ts")).toBe(false);
        expect(selected.readDirectory("")).not.toContainEqual({ name: "hidden", isDirectory: true });
        expect(session.sourceFor("hidden/one.ts")).toBeUndefined();
        expect(session.sourceFor("src/link.ts")).toBeUndefined();
        expect(session.sourceFor("support.d.ts")).toBeDefined();
        return context.sourceModules.map(({ filePath }) => filePath);
      },
    }, () => ({ entities: [], families: ["extension:sample"], relations: [] }),
    undefined, () => ["support.d.ts", "hidden/one.ts"]);
    const result = typescript({
      mode: "review", globs: ["src/app.ts"], excludePaths: ["hidden"], extensions: [extension],
    }).collect(files);
    expect(result.catalog.read(key)).toEqual(["src/app.ts"]);
    expect(result.catalog.provenance.snapshot.fingerprint).toBe(snapshot.fingerprint);
    const support = result.output.limits.filter(({ detail }) => detail.startsWith("Support source"));
    expect(support).toMatchObject([{ kind: "not-collected", location: { file: "hidden/one.ts" } }]);
    expect(result.output.limitScopes?.get(support[0])).toEqual({ families: ["extension:sample"], paths: ["hidden/one.ts"] });
  });

  it("applies provider exclusions to inventory-only resource targets", () => {
    const files = new SnapshotFileSystem(createSnapshot({
      label: "resource visibility", source: "memory",
      files: { "src/app.ts": "import '../hidden/shader.frag?raw'; import '../public/shader.frag?raw';" },
      uncaptured: [
        { kind: "file", path: "hidden/shader.frag", reason: "not-selected" },
        { kind: "file", path: "public/shader.frag", reason: "not-selected" },
      ],
    }));
    const { catalog } = typescript({ mode: "review", excludePaths: ["hidden"] }).collect(files);
    const tree: ReviewSourceTree | undefined = catalog.read(sourceTreeFactsKey)[0];
    expect(tree?.typescriptEvidence?.moduleSites).toMatchObject([
      { specifier: "../hidden/shader.frag?raw", target: { state: "local-missing" } },
      { specifier: "../public/shader.frag?raw", target: { state: "internal", file: "public/shader.frag" } },
    ]);
  });
});
