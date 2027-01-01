import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import v8 from "node:v8";
import zlib from "node:zlib";

import { afterEach, describe, expect, it } from "@jest/globals";

import { storeCacheKey, type CachedStorePayload } from "../engine/cache";
import { SnapshotFileSystem } from "./filesystem";
import { diskStoreCache, storeCacheFileName } from "./index";
import { writeStoreCacheToGzipFile } from "./store-cache-codec";
import { snapshotFromFiles } from "./snapshot";

const temporaryDirectories = new Set<string>();

const temporaryDirectory = (name: string): string => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), `arch-engine-${name}-`));
  temporaryDirectories.add(directory);
  return directory;
};

const createCache = () => {
  const directory = temporaryDirectory("store-cache");
  const repositoryRoot = temporaryDirectory("store-cache-root");
  return { cache: diskStoreCache(directory, { excludeRoots: [repositoryRoot] }), directory };
};

const payloadFor = (key: string): CachedStorePayload => ({ catalogs: [], key, outputs: [], v: 8 });

const nonJsonValues: readonly (readonly [string, unknown])[] = [
  ["Map", new Map([["key", "value"]])],
  ["Set", new Set(["value"])],
  ["BigInt", 1n],
  ["Buffer", Buffer.from("value")],
  ["typed array", new Uint8Array([1])],
];

const cacheKeyForVersion = (provenance: SnapshotFileSystem["provenance"], version: number): string =>
  createHash("sha256").update(JSON.stringify({
    dependencyTypes: provenance.dependencyTypes,
    fingerprint: provenance.snapshot.fingerprint,
    providers: ["test-provider-v1"],
    root: provenance.snapshot.root,
    v: version,
  })).digest("hex");

afterEach(() => {
  for (const directory of temporaryDirectories) fs.rmSync(directory, { force: true, recursive: true });
  temporaryDirectories.clear();
});

describe("disk store cache", () => {
  it("writes a gzipped payload under its cache filename and reads it back", () => {
    const { cache, directory } = createCache();
    const key = "round-trip";
    const payload = payloadFor(key);

    cache.set(key, payload);

    expect(storeCacheFileName(key)).toBe(`${key}.v8.gz`);
    const file = path.join(directory, storeCacheFileName(key));
    const compressed = fs.readFileSync(file);
    expect(v8.deserialize(zlib.gunzipSync(compressed))).toEqual(payload);
    expect(cache.get(key)).toEqual(payload);
  });

  it("versions store cache keys separately from earlier formats", () => {
    const provenance = new SnapshotFileSystem(snapshotFromFiles({ "src/a.ts": "export const a = 1;" })).provenance;
    const providers = [{ configKey: "test-provider-v1", name: "test", sources: () => [] }];
    const key = storeCacheKey(provenance, providers);

    expect(key).toBe(cacheKeyForVersion(provenance, 8));
    expect(key).not.toBe(cacheKeyForVersion(provenance, 7));
    expect(key).not.toBe(cacheKeyForVersion(provenance, 6));
  });

  it("rejects a v7 payload even at the current key and reads its replacement", () => {
    const { cache, directory } = createCache();
    const payload = payloadFor("same-key");
    const file = path.join(directory, storeCacheFileName(payload.key));
    writeStoreCacheToGzipFile(file, { ...payload, v: 7 });
    expect(cache.get(payload.key)).toBeUndefined();
    cache.set(payload.key, payload);
    expect(cache.get(payload.key)).toEqual(payload);
  });

  it("treats the previous JSON cache format as a miss", () => {
    const { cache, directory } = createCache();
    const payload = payloadFor("legacy-json");
    const file = path.join(directory, storeCacheFileName(payload.key));
    fs.writeFileSync(file, zlib.gzipSync(Buffer.from(JSON.stringify({ ...payload, v: 7 }))));

    expect(cache.get(payload.key)).toBeUndefined();
  });

  it("ignores a legacy uncompressed cache file", () => {
    const { cache, directory } = createCache();
    const key = "legacy";
    fs.writeFileSync(path.join(directory, `${key}.json`), JSON.stringify(payloadFor(key)));

    expect(cache.get(key)).toBeUndefined();
  });

  it("treats a corrupt gzip cache file as a miss", () => {
    const { cache, directory } = createCache();
    fs.writeFileSync(path.join(directory, storeCacheFileName("corrupt")), "not gzip data");

    expect(cache.get("corrupt")).toBeUndefined();
  });

  it.each(nonJsonValues)("treats a persisted %s catalog value as a miss", (kind, value) => {
    const { cache, directory } = createCache();
    const key = `non-json-${kind}`;
    const file = path.join(directory, storeCacheFileName(key));
    writeStoreCacheToGzipFile(file, { ...payloadFor(key), catalogs: [[["test", [value]]]] });

    expect(cache.get(key)).toBeUndefined();
  });

  it("preserves an own __proto__ catalog key without polluting the object prototype", () => {
    const { cache, directory } = createCache();
    const key = "proto-catalog";
    const value = JSON.parse("{\"__proto__\":{\"polluted\":true},\"safe\":1}") as Record<string, unknown>;
    const file = path.join(directory, storeCacheFileName(key));
    writeStoreCacheToGzipFile(file, { ...payloadFor(key), catalogs: [[["test", [value]]]] });

    const restoredValue = cache.get(key)?.catalogs[0]?.[0]?.[1][0] as Record<string, unknown> | undefined;
    expect(restoredValue).toEqual(value);
    expect(restoredValue && Object.hasOwn(restoredValue, "__proto__")).toBe(true);
    expect(restoredValue?.polluted).toBeUndefined();
    expect(restoredValue?.safe).toBe(1);
  });

  it("round-trips 550,000 distinct entities through the disk cache", () => {
    const { cache } = createCache();
    const key = "large-payload";
    // JSON escaping expands these NULs past the 512 MiB string limit while V8 stores them compactly.
    const detailPadding = "\0".repeat(135);
    const entityFor = (index: number) => ({
      attrs: { detail: `${index}:${detailPadding}` },
      certainty: "syntax" as const,
      id: `typescript:module:${index}`,
      kind: "module" as const,
      location: { column: 1, file: `src/file-${index}.ts`, line: index + 1 },
      name: `file-${index}.ts`,
      provider: "typescript",
      qualifiedName: `src/file-${index}.ts`,
      subkind: "ts",
    });
    const entities = Array.from({ length: 550_000 }, (_, index) => entityFor(index));
    const payload: CachedStorePayload = {
      catalogs: [],
      key,
      outputs: [{ collected: ["module"], entities, limits: [], provider: "typescript", relations: [], universe: ["src/a.ts"] }],
      v: 8,
    };

    cache.set(key, payload);
    const restored = cache.get(key);
    expect(restored?.key).toBe(key);
    expect(restored?.outputs[0]?.entities.length).toBe(550_000);
    expect(restored?.outputs[0]?.entities[0]).toEqual(entityFor(0));
    expect(restored?.outputs[0]?.entities[549_999]).toEqual(entityFor(549_999));
  });
});
