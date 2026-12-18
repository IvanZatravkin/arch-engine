import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

import { afterEach, describe, expect, it } from "@jest/globals";

import { storeCacheKey, type CachedStorePayload } from "../engine/cache";
import { SnapshotFileSystem } from "./filesystem";
import { diskStoreCache, storeCacheFileName } from "./index";
import { readJsonFromGzipBuffer, writeJsonToGzipFile } from "./store-cache-codec";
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

const payloadFor = (key: string): CachedStorePayload => ({ catalogs: [], key, outputs: [], v: 6 });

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

    expect(storeCacheFileName(key)).toBe(`${key}.json.gz`);
    const file = path.join(directory, storeCacheFileName(key));
    const compressed = fs.readFileSync(file);
    expect(zlib.gunzipSync(compressed).toString("utf8")).toBe(JSON.stringify(payload));
    expect(cache.get(key)).toEqual(payload);
  });

  it("versions store cache keys separately from version 5", () => {
    const provenance = new SnapshotFileSystem(snapshotFromFiles({ "src/a.ts": "export const a = 1;" })).provenance;
    const providers = [{ configKey: "test-provider-v1", name: "test", sources: () => [] }];
    const key = storeCacheKey(provenance, providers);

    expect(key).toBe(cacheKeyForVersion(provenance, 6));
    expect(key).not.toBe(cacheKeyForVersion(provenance, 5));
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

  it("round-trips payloads whose JSON representation exceeds V8's 512 MiB string limit", () => {
    const { cache } = createCache();
    const key = "large-payload";
    const sharedEntity = {
      attrs: { detail: "x".repeat(450) },
      certainty: "syntax" as const,
      id: `typescript:module:${"a/".repeat(250)}file.ts`,
      kind: "module" as const,
      location: { column: 1, file: "src/a.ts", line: 1 },
      name: "file.ts",
      provider: "typescript",
      qualifiedName: "src/a.ts",
      subkind: "ts",
    };
    const entities = new Array(550_000).fill(sharedEntity);
    const payload: CachedStorePayload = {
      catalogs: [],
      key,
      outputs: [{ collected: ["module"], entities, limits: [], provider: "typescript", relations: [], universe: ["src/a.ts"] }],
      v: 6,
    };

    cache.set(key, payload);
    const restored = cache.get(key);
    expect(restored?.key).toBe(key);
    expect(restored?.outputs[0]?.entities.length).toBe(550_000);
    expect(restored?.outputs[0]?.entities[0]).toEqual(sharedEntity);
    expect(restored?.outputs[0]?.entities[549_999]).toEqual(sharedEntity);
  });

  it("serializes undefined array elements as null and validates >256 MiB spans and __proto__ keys", () => {
    const dir = temporaryDirectory("codec-edge");
    const filePath = path.join(dir, "undef.json.gz");
    writeJsonToGzipFile(filePath, [1, undefined, "ok"]);
    expect(readJsonFromGzipBuffer(fs.readFileSync(filePath))).toEqual([1, null, "ok"]);

    const pad = Buffer.alloc(257 * 1024 * 1024, 0x20);
    const largeObj = Buffer.concat([Buffer.from("{\"__proto__\":{\"safe\":1},\"x\":1"), pad, Buffer.from("}")]);
    const parsedObj = readJsonFromGzipBuffer(zlib.gzipSync(largeObj, { level: 1 })) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(parsedObj, "__proto__")).toBe(true);
    expect((parsedObj as { safe?: unknown }).safe).toBeUndefined();
    expect(parsedObj.x).toBe(1);

    for (const bad of [
      Buffer.concat([Buffer.from("{\"a\":1 "), pad, Buffer.from("\"b\":2}")]),
      Buffer.concat([Buffer.from("{\"a\":1,"), pad, Buffer.from("}")]),
      Buffer.concat([Buffer.from("[1 "), pad, Buffer.from("2]")]),
      Buffer.concat([Buffer.from("[1,"), pad, Buffer.from("]")]),
      Buffer.concat([Buffer.from("{\"a\":1}"), pad, Buffer.from("trailing")]),
    ]) {
      expect(() => readJsonFromGzipBuffer(zlib.gzipSync(bad, { level: 1 }))).toThrow(SyntaxError);
    }
  });
});
