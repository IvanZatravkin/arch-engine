import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "@jest/globals";

import { clearStoreCache, createMemoryStoreCache, openEngine, typescript } from "../engine";
import { storeCacheKey, type CachedStorePayload } from "../engine/cache";
import { createSnapshot, diskStoreCache, SnapshotFileSystem } from "../snapshot";
import { STORE_CACHE_VERSION } from "../snapshot/store-cache";

import { yaml } from "./index";

const fixture = (files: Readonly<Record<string, string>>) => openEngine(createSnapshot({ files, label: "yaml-fixture", source: "memory" }), { providers: [yaml()], cache: false });

describe("captured YAML paths", () => {
  it("queries mapping keys and sequence entries with exclusive source spans", () => {
    const engine = fixture({ "ci.yaml": "build:\n  script: make\n\nintegration:\n  script:\n    - make it\n  needs: [build]\n" });
    const paths = ["integration", "integration.script", "integration.script.0"].map((qualifiedName) =>
      engine.query().files("ci.yaml").declarations({ qualifiedName }).one());
    expect(paths.map(({ location }) => [location.line, location.endLine])).toEqual([[4, 7], [5, 6], [6, 6]]);
    expect(paths.map(({ subkind }) => subkind)).toEqual(["yaml-key", "yaml-key", "yaml-item"]);
  });

  it("preserves duplicate keys and records parser incompleteness", () => {
    const engine = fixture({ "duplicate.yml": "value: first\nvalue: second\n" });
    const result = engine.query().files("duplicate.yml").declarations({ qualifiedName: "value" }).all();
    expect(result.items.map(({ location }) => location.line)).toEqual([1, 2]);
    expect(result.limits).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "parse-error", provider: "yaml" })]));
  });

  it("marks unsupported paths, does not expand aliases, and handles root sequences", () => {
    const engine = fixture({
      "paths.yaml": "? [complex, key]\n: ignored\nsettings:\n  dotted.key: ignored\nsource: &source { visible: yes }\ncopy: *source\n",
      "root.yml": "- first\n- second\n",
    });
    const copy = engine.query().files("paths.yaml").declarations({ qualifiedName: "copy.visible" }).all();
    expect(copy.items).toHaveLength(0);
    expect(copy.limits.some(({ kind }) => kind === "not-collected")).toBe(true);
    expect(engine.query().files("paths.yaml").declarations().all().limits.filter(({ kind }) => kind === "not-collected").length).toBeGreaterThanOrEqual(3);
    expect(engine.query().files("root.yml").declarations({ qualifiedName: "0" }).one().subkind).toBe("yaml-item");
  });

  it("uses UTF-16 columns and marks additional documents incomplete", () => {
    const engine = fixture({ "unicode.yaml": "items: [😀, target]\r\n---\r\nignored: true\r\n" });
    const result = engine.query().files("unicode.yaml").declarations({ qualifiedName: "items.1" }).all();
    expect(result.items[0]?.location.column).toBe(13);
    expect(result.limits).toMatchObject([{ kind: "not-collected", provider: "yaml" }]);
  });

  it("keeps facts, locations and limits identical on a cache hit", () => {
    const snapshot = createSnapshot({ files: { "duplicate.yaml": "key: one\nkey: two\n" }, label: "warm-fixture", source: "memory" });
    const cache = createMemoryStoreCache();
    const cold = openEngine(snapshot, { providers: [yaml()], cache }).query().files("duplicate.yaml").declarations().all();
    const warm = openEngine(snapshot, { providers: [yaml()], cache }).query().files("duplicate.yaml").declarations().all();
    expect(warm).toEqual(cold);
  });

  it("does not reuse a warm store across different YAML globs", () => {
    const snapshot = createSnapshot({
      files: { "alpha/in.yaml": "alpha: true\n", "beta/in.yaml": "beta: true\n" },
      label: "glob-cache-fixture", source: "memory",
    });
    const cache = createMemoryStoreCache();
    openEngine(snapshot, { providers: [yaml({ globs: ["alpha/**/*.yaml"] })], cache });

    const beta = openEngine(snapshot, { providers: [yaml({ globs: ["beta/**/*.yaml"] })], cache });
    expect(beta.query().files("beta/in.yaml").declarations({ qualifiedName: "beta" }).one().name).toBe("beta");
  });

  it("does not reuse a warm store across different YAML exclusions", () => {
    const snapshot = createSnapshot({
      files: { "alpha/in.yaml": "alpha: true\n", "beta/in.yaml": "beta: true\n" },
      label: "exclusion-cache-fixture", source: "memory",
    });
    const cache = createMemoryStoreCache();
    const alphaProvider = yaml({ excludedDirectories: ["alpha"], globs: ["config/**/*.yaml"] });
    expect([alphaProvider.sourceGlobs, alphaProvider.excludedDirectories]).toEqual([
      ["config/**/*.yaml"], ["alpha"],
    ]);
    openEngine(snapshot, { providers: [alphaProvider], cache });

    const alpha = openEngine(snapshot, { providers: [yaml({ excludedDirectories: ["beta"] })], cache });
    expect(alpha.query().files("alpha/in.yaml").declarations({ qualifiedName: "alpha" }).one().name).toBe("alpha");
  });

  it("misses a disk cache warmed with pre-fix selection semantics for YAML and TypeScript", () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "yaml-cache-key-"));
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yaml-cache-root-"));
    try {
      const disk = diskStoreCache(cacheDir, { excludeRoots: [repoRoot] });
      const snapshot = createSnapshot({
        files: { "dist/a.ts": "export const a = 1;", "dist/a.yaml": "a: 1\n", "tsconfig.json": "{}" },
        label: "excluded-cache-invalidation", source: "memory",
      });
      const provenance = new SnapshotFileSystem(snapshot).provenance;
      for (const [provider, moduleFile, queryGlob] of [
        [yaml({ excludedDirectories: ["dist"], globs: ["dist/**/*.yaml"] }), "dist/a.yaml", "dist/**/*.yaml"],
        [typescript({ excludedDirectories: ["dist"], globs: ["dist/**/*.ts"], tsconfig: "tsconfig.json" }), "dist/a.ts", "dist/**/*.ts"],
      ] as const) {
        const currentConfig = JSON.parse(provider.configKey!) as Record<string, unknown>;
        const previousConfig = { ...currentConfig };
        delete previousConfig.selectionVersion;
        const oldKey = createHash("sha256").update(JSON.stringify({
          dependencyTypes: provenance.dependencyTypes,
          fingerprint: provenance.snapshot.fingerprint,
          providers: [JSON.stringify(previousConfig)],
          root: provenance.snapshot.root,
          v: STORE_CACHE_VERSION,
        })).digest("hex");
        const stale: CachedStorePayload = {
          catalogs: [],
          key: oldKey,
          outputs: [{
            collected: ["declaration", "module"],
            entities: [{
              certainty: "syntax", id: `${provider.name}:module:${moduleFile}`, kind: "module",
              location: { column: 1, file: moduleFile, line: 1 }, name: path.posix.basename(moduleFile),
              provider: provider.name, qualifiedName: moduleFile, subkind: "source",
            }],
            limits: [], provider: provider.name, relations: [], universe: [moduleFile],
          }],
          v: STORE_CACHE_VERSION,
        };
        disk.set(oldKey, stale);
        expect(storeCacheKey(provenance, [provider])).not.toBe(oldKey);

        clearStoreCache();
        const engine = openEngine(snapshot, { cacheDirectory: cacheDir, cacheRepositoryRoot: repoRoot, providers: [provider] });
        const result = engine.query().files(queryGlob).expect(0);
        expect([provider.name, result.count, result.ok, result.limits]).toEqual([provider.name, 0, true, []]);
      }
    } finally {
      clearStoreCache();
      fs.rmSync(cacheDir, { force: true, recursive: true });
      fs.rmSync(repoRoot, { force: true, recursive: true });
    }
  });
});
