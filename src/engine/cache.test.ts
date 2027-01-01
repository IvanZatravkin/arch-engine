import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import v8 from "node:v8";
import zlib from "node:zlib";

import { beforeEach, describe, expect, it } from "@jest/globals";

import { defineFactKey, sourceTreeFactsKey, type FactQuery } from "../querying";
import { captureDirectory, createSnapshot, diskStoreCache, SnapshotFileSystem, snapshotFromFiles } from "../snapshot";

import { clearStoreCache, createMemoryStoreCache, openEngine, rust, typescript, unavailable, type EngineProvider } from "./index";
import { loadParser } from "./navigation.fixture";
import type { CachedStorePayload, StoreCache } from "./cache";

const tempDir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "arch-engine-cache-"));

describe("store cache", () => {
  beforeEach(() => {
    clearStoreCache();
  });

  it("reuses the store in memory for identical snapshot and provider configuration", () => {
    let collections = 0;
    const baseProvider = typescript({ tsconfig: "tsconfig.json" });
    const counted: EngineProvider = {
      ...baseProvider,
      collect(files) {
        collections += 1;
        return baseProvider.collect(files);
      },
    };
    const snapshot = snapshotFromFiles({
      "tsconfig.json": "{}",
      "src/a.ts": "export function alpha() { return 1; }",
    });

    const first = openEngine(snapshot, { providers: [counted] });
    const second = openEngine(snapshot, { providers: [counted] });

    expect(collections).toBe(1);
    expect(first.query().declarations({ name: "alpha" }).one().location.line).toBe(1);
    expect(second.query().declarations({ name: "alpha" }).one().location.line).toBe(1);
    expect(second.facts(sourceTreeFactsKey)[0]?.declarations.some(({ name }) => name === "alpha")).toBe(true);
  });

  it("ignores a cached store written with the previous TypeScript provider identity", () => {
    const snapshot = createSnapshot({
      files: {
        "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@b": ["src/absent", "src/b"] } } }),
        "src/a.ts": "import { value } from '@b'; export const result = value;",
      },
      label: "legacy-cache",
      source: "memory",
      uncaptured: [{ kind: "file", path: "src/b.ts", reason: "too-large" }],
    });
    const provider = typescript({ tsconfig: "tsconfig.json", extensions: [{
      cacheKey: "cache-identity-probe-v1", key: defineFactKey<string>("cache-identity-probe"), collect: () => [],
    }] });
    const provenance = new SnapshotFileSystem(snapshot).provenance;
    const previousConfig = JSON.parse(provider.configKey!);
    delete previousConfig.compilerIdentity;
    previousConfig.name = "typescript-v2";
    previousConfig.factsVersion = 6;
    const legacyKey = createHash("sha256").update(JSON.stringify({
      dependencyTypes: provenance.dependencyTypes,
      fingerprint: provenance.snapshot.fingerprint,
      providers: [JSON.stringify(previousConfig)],
      root: provenance.snapshot.root,
      v: 6,
    })).digest("hex");
    const stale: CachedStorePayload = {
      catalogs: [],
      key: legacyKey,
      outputs: [{
        collected: ["declaration", "imports", "module"], entities: [], limits: [], provider: "typescript", relations: [], universe: ["src/a.ts"],
      }],
      v: 8,
    };
    const entries = new Map([[legacyKey, stale]]);
    const cache: StoreCache = {
      get: (key) => entries.get(key),
      set: (key, payload) => { entries.set(key, payload); },
    };
    let collections = 0;
    const counted: EngineProvider = {
      ...provider,
      collect(files) { collections += 1; return provider.collect(files); },
    };

    const engine = openEngine(snapshot, { cache, providers: [counted] });
    const imports = engine.query().files("src/a.ts").imports().expect(0);
    expect([collections, imports.count, imports.ok, imports.limits.map(({ targetFile }) => targetFile)])
      .toEqual([1, 0, false, ["src/b.ts"]]);
  });

  it("invalidates when snapshot fingerprint, tsconfig, providers, or flags change", async () => {
    const baseFiles = {
      "tsconfig.json": "{}",
      "tsconfig.alt.json": "{}",
      "src/a.ts": "export function alpha() { return 1; }",
      "src/b.rs": "pub fn beta() -> usize { 1 }",
    };
    const snap1 = snapshotFromFiles(baseFiles, "rev1");
    const snap2 = snapshotFromFiles({ ...baseFiles, "src/a.ts": "export function beta() { return 2; }" }, "rev2");

    let tsRuns = 0;
    const wrapTs = (tsconfig: string, globs?: readonly string[]): EngineProvider => {
      const inner = typescript({ globs, tsconfig });
      return { ...inner, collect: (files) => { tsRuns += 1; return inner.collect(files); } };
    };

    openEngine(snap1, { providers: [wrapTs("tsconfig.json")] });
    expect(tsRuns).toBe(1);

    openEngine(snap1, { providers: [wrapTs("tsconfig.json")] });
    expect(tsRuns).toBe(1);

    const changed = openEngine(snap2, { providers: [wrapTs("tsconfig.json")] });
    expect(tsRuns).toBe(2);
    expect(changed.query().declarations({ name: "beta" }).one().name).toBe("beta");
    expect(changed.query().declarations({ name: "alpha" }).all().items).toHaveLength(0);

    openEngine(snap1, { providers: [wrapTs("tsconfig.alt.json")] });
    expect(tsRuns).toBe(3);

    openEngine(snap1, { providers: [wrapTs("tsconfig.json", ["src/a.ts"])] });
    expect(tsRuns).toBe(4);

    openEngine(snap1, { providers: [wrapTs("tsconfig.json"), unavailable("rust", "off")] });
    expect(tsRuns).toBe(5);

    openEngine(snap1, { dependencyTypes: "installed", providers: [wrapTs("tsconfig.json")] });
    expect(tsRuns).toBe(6);
    openEngine(snap1, { dependencyTypes: "installed", providers: [wrapTs("tsconfig.json")] });
    expect(tsRuns).toBe(7);

    const parser = await loadParser();
    openEngine(snap1, { providers: [wrapTs("tsconfig.json"), rust({ parser })] });
    expect(tsRuns).toBe(8);
  });

  it("does not reuse root-dependent TypeScript resolution across snapshot mounts", () => {
    const contents = {
      "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: "/review-a", paths: { "@b": ["src/b"] } } }),
      "src/a.ts": "import { value } from '@b'; export const result = value;",
      "src/b.ts": "export const value = 1;",
    };
    const provider = typescript({ tsconfig: "tsconfig.json" });
    const first = openEngine(createSnapshot({ files: contents, label: "same", root: "/review-a", source: "directory" }), { providers: [provider] });
    const secondSnapshot = createSnapshot({ files: contents, label: "same", root: "/review-b", source: "directory" });
    const second = openEngine(secondSnapshot, { providers: [provider] });

    expect(first.graph.snapshot.root).toBe("/review-a");
    expect(second.graph.snapshot.root).toBe("/review-b");
    expect(first.facts(sourceTreeFactsKey)[0]?.modules.map(({ absolutePath }) => absolutePath))
      .toEqual(["/review-a/src/a.ts", "/review-a/src/b.ts"]);
    expect(second.facts(sourceTreeFactsKey)[0]?.modules.map(({ absolutePath }) => absolutePath))
      .toEqual(["/review-b/src/a.ts", "/review-b/src/b.ts"]);
  });

  it("bypasses caching when cache is false", () => {
    let collections = 0;
    const baseProvider = typescript({ tsconfig: "tsconfig.json" });
    const counted: EngineProvider = {
      ...baseProvider,
      collect(files) {
        collections += 1;
        return baseProvider.collect(files);
      },
    };
    const snapshot = snapshotFromFiles({ "tsconfig.json": "{}", "src/a.ts": "export function alpha() {}" });
    openEngine(snapshot, { cache: false, providers: [counted] });
    openEngine(snapshot, { cache: false, providers: [counted] });
    expect(collections).toBe(2);
  });

  it("persists to an external disk cache directory across process cache clears and preserves limits and facts", () => {
    const cacheDir = tempDir();
    const customCacheDir = tempDir();
    const repoRoot = tempDir();
    try {
      const extKey = defineFactKey<{ filePath: string; kind: string }>("custom-ext");
      const extQuery: FactQuery<{ filePath: string; kind: string }> = {
        cacheKey: "source-module-paths-v1",
        collect: (ctx) => ctx.sourceModules.map(({ filePath }) => ({ filePath, kind: "source" })),
        key: extKey,
      };
      let collections = 0;
      const baseTs = typescript({ extensions: [extQuery], tsconfig: "tsconfig.json" });
      const counted: EngineProvider = {
        ...baseTs,
        collect(files) {
          collections += 1;
          return baseTs.collect(files);
        },
      };
      const snapshot = createSnapshot({
        files: {
          "tsconfig.json": "{}",
          "src/a.ts": "import './missing';\nexport function alpha() { return 1; }",
          "crates/a.rs": "pub fn r() {}",
        },
        label: "git-rev",
        revision: "deadbeef",
        source: "git",
      });

      const first = openEngine(snapshot, { providers: [counted, unavailable("rust", "no parser")] });
      expect(collections).toBe(1);
      const warmed = openEngine(snapshot, { cacheDirectory: cacheDir, cacheRepositoryRoot: repoRoot, providers: [counted, unavailable("rust", "no parser")] });
      expect(warmed.query().files("src/**").declarations({ name: "alpha" }).one().name).toBe("alpha");
      expect(fs.readdirSync(cacheDir).some((name) => name.endsWith(".v8.gz"))).toBe(true);

      // Simulate a fresh process by clearing the in-memory store cache.
      clearStoreCache();

      const second = openEngine(snapshot, { cacheDirectory: cacheDir, cacheRepositoryRoot: repoRoot, providers: [counted, unavailable("rust", "no parser")] });
      expect(collections).toBe(1);
      expect(second.query().files("src/**").declarations({ name: "alpha" }).one().location.endLine).toBe(2);
      expect(second.facts(extKey)).toEqual([{ filePath: "src/a.ts", kind: "source" }]);
      expect(second.query().files("src/**").all().limits.some(({ kind }) => kind === "unresolved-import")).toBe(false);
      const limits = second.query().files("src/**").imports().all().limits;
      expect(limits.some(({ kind }) => kind === "unresolved-import")).toBe(true);
      expect(first.graph.snapshot.fingerprint).toBe(second.graph.snapshot.fingerprint);

      const customCache = createMemoryStoreCache();
      openEngine(snapshot, { cache: customCache, providers: [counted, unavailable("rust", "no parser")] });
      expect(collections).toBe(2);
      openEngine(snapshot, {
        cache: customCache, cacheDirectory: customCacheDir, cacheRepositoryRoot: repoRoot,
        providers: [counted, unavailable("rust", "no parser")],
      });
      expect(fs.readdirSync(customCacheDir).some((name) => name.endsWith(".v8.gz"))).toBe(true);
      clearStoreCache();
      const customDiskHit = openEngine(snapshot, {
        cacheDirectory: customCacheDir, cacheRepositoryRoot: repoRoot,
        providers: [counted, unavailable("rust", "no parser")],
      });
      expect(collections).toBe(2);
      expect(customDiskHit.facts(extKey)).toEqual([{ filePath: "src/a.ts", kind: "source" }]);
    } finally {
      fs.rmSync(cacheDir, { force: true, recursive: true });
      fs.rmSync(customCacheDir, { force: true, recursive: true });
      fs.rmSync(repoRoot, { force: true, recursive: true });
    }
  });

  it("ignores corrupt disk cache entries and recomputes cleanly", () => {
    const cacheDir = tempDir();
    const repoRoot = tempDir();
    try {
      const snapshot = snapshotFromFiles({ "tsconfig.json": "{}", "src/a.ts": "export function alpha() {}" });
      const provider = typescript({ tsconfig: "tsconfig.json" });
      let collections = 0;
      const counted: EngineProvider = { ...provider, collect: (files) => { collections += 1; return provider.collect(files); } };
      openEngine(snapshot, { cacheDirectory: cacheDir, cacheRepositoryRoot: repoRoot, providers: [counted] });
      const [file] = fs.readdirSync(cacheDir);
      const payload = v8.deserialize(zlib.gunzipSync(fs.readFileSync(path.join(cacheDir, file))));
      payload.outputs = [null];
      fs.writeFileSync(path.join(cacheDir, file), zlib.gzipSync(v8.serialize(payload)));
      clearStoreCache();

      const recovered = openEngine(snapshot, { cacheDirectory: cacheDir, cacheRepositoryRoot: repoRoot, providers: [counted] });
      expect(collections).toBe(2);
      expect(recovered.query().declarations({ name: "alpha" }).one().location.line).toBe(1);
    } finally {
      fs.rmSync(cacheDir, { force: true, recursive: true });
      fs.rmSync(repoRoot, { force: true, recursive: true });
    }
  });

  it("rejects cache directories inside the analysed repository", () => {
    const repoDir = tempDir();
    try {
      fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
      fs.writeFileSync(path.join(repoDir, "tsconfig.json"), "{}");
      fs.writeFileSync(path.join(repoDir, "src/a.ts"), "export const a = 1;");
      const snapshot = captureDirectory(repoDir, "repo");
      const inside = path.join(repoDir, ".cache");
      expect(() => openEngine(snapshot, { cacheDirectory: inside, cacheRepositoryRoot: repoDir, providers: [typescript({ tsconfig: "tsconfig.json" })] }))
        .toThrow(/outside the analysed repository/u);
      expect(() => diskStoreCache(repoDir, { excludeRoots: [repoDir] })).toThrow(/outside the analysed repository/u);
      expect(() => diskStoreCache(path.join(os.tmpdir(), "cache-no-root"), { excludeRoots: [] })).toThrow(/explicit analysed repository roots/u);
      expect(() => openEngine(createSnapshot({ files: { "src/a.ts": "export const a = 1;" }, label: "git-repo", source: "git" }), {
        cacheDirectory: inside, cacheRepositoryRoot: repoDir, providers: [typescript({ tsconfig: "tsconfig.json" })],
      })).toThrow(/outside the analysed repository/u);
      expect(() => openEngine(snapshot, { cacheDirectory: path.join(os.tmpdir(), "missing-root-cache"), providers: [typescript({ tsconfig: "tsconfig.json" })] }))
        .toThrow(/cacheRepositoryRoot is required/u);
    } finally {
      fs.rmSync(repoDir, { force: true, recursive: true });
    }
  });
});
