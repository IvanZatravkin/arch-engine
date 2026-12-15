import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { beforeEach, describe, expect, it } from "@jest/globals";

import { parseFlags } from "../cli/args";
import { openInput } from "../cli/input";
import { defineFactKey, sourceTreeFactsKey, type FactQuery } from "../querying";
import { snapshotFromFiles } from "../snapshot";

import { clearStoreCache, createMemoryStoreCache, engineExtension, openEngine, rust, typescript, type EngineProvider } from "./index";
import { captureFixture, loadParser } from "./navigation.fixture";
import type { CachedStorePayload } from "./cache";

const tempDir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "arch-engine-cache-ext-"));

describe("store cache extensions and CLI roots", () => {
  beforeEach(() => {
    clearStoreCache();
  });

  it("recollects when a custom cache returns a payload with the wrong version or key", () => {
    const snapshot = snapshotFromFiles({ "tsconfig.json": "{}", "src/a.ts": "export const alpha = 1;" });
    const provider = typescript({ tsconfig: "tsconfig.json" });
    let collections = 0;
    const counted: EngineProvider = { ...provider, collect: (files) => { collections += 1; return provider.collect(files); } };

    for (const corrupt of [
      (payload: CachedStorePayload) => ({ ...payload, v: 3 } as unknown as CachedStorePayload),
      (payload: CachedStorePayload) => ({ ...payload, key: "stale" }),
    ]) {
      const memory = createMemoryStoreCache();
      openEngine(snapshot, { cache: memory, providers: [counted] });
      const stale = {
        get(key: string) { const payload = memory.get(key); return payload === undefined ? undefined : corrupt(payload); },
        set(key: string, payload: CachedStorePayload) { memory.set(key, payload); },
      };
      clearStoreCache();
      openEngine(snapshot, { cache: stale, providers: [counted] });
    }

    expect(collections).toBe(4);
  });

  it("keys extension query behavior and bypasses extensions without a stable descriptor", () => {
    const snapshot = snapshotFromFiles({ "tsconfig.json": "{}", "src/a.ts": "export const a = 1;" });
    const key = defineFactKey<number>("same-extension-fact");
    const makeExtension = (cacheKey: string | undefined, value: number): FactQuery<number> => ({
      ...(cacheKey === undefined ? {} : { cacheKey }),
      collect: () => [value],
      key,
    });
    const first = openEngine(snapshot, { providers: [typescript({ tsconfig: "tsconfig.json", extensions: [makeExtension("one", 1)] })] });
    const second = openEngine(snapshot, { providers: [typescript({ tsconfig: "tsconfig.json", extensions: [makeExtension("two", 2)] })] });
    expect(first.facts(key)).toEqual([1]);
    expect(second.facts(key)).toEqual([2]);

    let collections = 0;
    const unkeyed = typescript({ tsconfig: "tsconfig.json", extensions: [makeExtension(undefined, 3)] });
    const counted: EngineProvider = { ...unkeyed, collect: (files) => { collections += 1; return unkeyed.collect(files); } };
    openEngine(snapshot, { providers: [counted] });
    openEngine(snapshot, { providers: [counted] });
    expect(collections).toBe(2);

    collections = 0;
    const unkeyedProvider: EngineProvider = {
      ...typescript({ tsconfig: "tsconfig.json" }), configKey: undefined,
      collect(files) { collections += 1; return typescript({ tsconfig: "tsconfig.json" }).collect(files); },
    };
    openEngine(snapshot, { providers: [unkeyedProvider] });
    openEngine(snapshot, { providers: [unkeyedProvider] });
    expect(collections).toBe(2);
  });

  it("keys EngineExtension normalisers and preserves extension limitFamilies across disk cache", () => {
    const cacheDir = tempDir();
    const repoRoot = tempDir();
    try {
      const snapshot = snapshotFromFiles({ "tsconfig.json": "{}", "src/a.ts": "export const a = 1;" });
      const key = defineFactKey<string>("ext-normaliser-fact");
      const query: FactQuery<string> = { cacheKey: "q-v1", key, collect: () => ["a"] };

      let unkeyedRuns = 0;
      const unkeyedExt = engineExtension(query, () => ({ entities: [], families: ["extension"], relations: [] }));
      const unkeyedBase = typescript({ tsconfig: "tsconfig.json", extensions: [unkeyedExt] });
      const countedUnkeyed: EngineProvider = { ...unkeyedBase, collect: (files) => { unkeyedRuns += 1; return unkeyedBase.collect(files); } };
      openEngine(snapshot, { providers: [countedUnkeyed] });
      openEngine(snapshot, { providers: [countedUnkeyed] });
      expect(unkeyedRuns).toBe(2);

      let keyedRuns = 0;
      const keyedExt = engineExtension(query, () => ({
        entities: [], families: ["extension"], relations: [],
        limits: [{ detail: "extension input missing", kind: "uncaptured" }],
      }), "norm-v1");
      const keyedBase = typescript({ tsconfig: "tsconfig.json", extensions: [keyedExt] });
      const countedKeyed: EngineProvider = { ...keyedBase, collect: (files) => { keyedRuns += 1; return keyedBase.collect(files); } };

      const first = openEngine(snapshot, { cacheDirectory: cacheDir, cacheRepositoryRoot: repoRoot, providers: [countedKeyed] });
      expect(first.query().extensions().expect(0).ok).toBe(false);
      expect(first.query().files("src/**").expect(1).ok).toBe(true);

      clearStoreCache();
      const second = openEngine(snapshot, { cacheDirectory: cacheDir, cacheRepositoryRoot: repoRoot, providers: [countedKeyed] });
      expect(keyedRuns).toBe(1);
      expect(second.query().extensions().expect(0).ok).toBe(false);
      expect(second.query().files("src/**").expect(1).ok).toBe(true);
    } finally {
      fs.rmSync(cacheDir, { force: true, recursive: true });
      fs.rmSync(repoRoot, { force: true, recursive: true });
    }
  });

  it("registers captured support sources and restores their path scopes from disk cache", () => {
    const cacheDir = tempDir();
    const repoRoot = tempDir();
    try {
      const key = defineFactKey<{ readonly registered: boolean }>("support-source-fact");
      const extension = engineExtension({
        cacheKey: "support-source-query-v1",
        key,
        collect: (context) => [{ registered: context.project?.getSourceFile(path.resolve(context.rootDirectory, "types/external.d.ts")) !== undefined }],
      }, (_facts, base) => {
        expect(base.entities.some(({ kind }) => kind === "module")).toBe(true);
        return { entities: [], families: ["extension:support"], limits: [], relations: [] };
      }, "support-source-normaliser-v1", () => ["types/external.d.ts"]);
      const provider = typescript({ tsconfig: "tsconfig.json", extensions: [extension] });
      const present = snapshotFromFiles({
        "tsconfig.json": "{}", "src/a.ts": "export const a = 1;", "types/external.d.ts": "export interface External {}",
      });
      const complete = openEngine(present, { providers: [provider] });
      expect(complete.facts(key)).toEqual([{ registered: true }]);
      expect(complete.query().files("src/a.ts").declarations().expect(1).ok).toBe(true);

      const missing = snapshotFromFiles({ "tsconfig.json": "{}", "src/a.ts": "export const a = 1;" });
      const first = openEngine(missing, { cacheDirectory: cacheDir, cacheRepositoryRoot: repoRoot, providers: [provider] });
      expect(first.query().extensions({ kind: "support" }).expect(0).ok).toBe(false);
      expect(first.query().files("src/a.ts").extensions({ kind: "support" }).expect(0).ok).toBe(true);

      clearStoreCache();
      const cached = openEngine(missing, { cacheDirectory: cacheDir, cacheRepositoryRoot: repoRoot, providers: [provider] });
      expect(cached.query().extensions({ kind: "support" }).expect(0).ok).toBe(false);
      expect(cached.query().files("src/a.ts").extensions({ kind: "support" }).expect(0).ok).toBe(true);
    } finally {
      fs.rmSync(cacheDir, { force: true, recursive: true });
      fs.rmSync(repoRoot, { force: true, recursive: true });
    }
  });

  it("does not reuse Rust facts across parser instances without an explicit parser key", async () => {
    const snapshot = captureFixture();
    const valid = openEngine(snapshot, { providers: [rust({ parser: await loadParser() })] });
    expect(valid.query().files("crates/render/src/audio.rs").all().limits.some(({ provider, kind }) => provider === "rust" && kind === "parse-error")).toBe(false);
    expect(valid.query().files("crates/render/src/audio.rs").declarations({ name: "encode_spectrum" }).one().name).toBe("encode_spectrum");

    const invalid = openEngine(snapshot, { providers: [rust({ parser: { parse: () => null } })] });
    expect(invalid.query().files("crates/render/src/audio.rs").all().limits.some(({ provider, kind }) => provider === "rust" && kind === "parse-error")).toBe(true);
  });

  it("keeps non-JSON extension facts intact by recollecting instead of hydrating them", () => {
    const cacheDir = tempDir();
    const repoRoot = tempDir();
    try {
      const key = defineFactKey<Set<string>>("set-extension-fact");
      let collections = 0;
      const provider = typescript({
        tsconfig: "tsconfig.json",
        extensions: [{ cacheKey: "set-v1", key, collect: () => { collections += 1; return [new Set(["kept"])]; } }],
      });
      const snapshot = snapshotFromFiles({ "tsconfig.json": "{}", "src/a.ts": "export const a = 1;" });
      const first = openEngine(snapshot, { cacheDirectory: cacheDir, cacheRepositoryRoot: repoRoot, providers: [provider] });
      expect(first.facts(key)[0]).toBeInstanceOf(Set);
      clearStoreCache();
      const second = openEngine(snapshot, { cacheDirectory: cacheDir, cacheRepositoryRoot: repoRoot, providers: [provider] });
      expect(collections).toBe(2);
      expect([...second.facts(key)[0]]).toEqual(["kept"]);
    } finally {
      fs.rmSync(cacheDir, { force: true, recursive: true });
      fs.rmSync(repoRoot, { force: true, recursive: true });
    }
  });

  it("recollects custom catalogs that do not declare serializable fact keys", () => {
    const cacheDir = tempDir();
    const repoRoot = tempDir();
    try {
      const base = typescript({ tsconfig: "tsconfig.json" });
      let collections = 0;
      const provider: EngineProvider = {
        ...base,
        configKey: "catalog-without-fact-keys-v1",
        collect(files) {
          collections += 1;
          const { catalog, output } = base.collect(files);
          return { catalog, output };
        },
      };
      const snapshot = snapshotFromFiles({ "tsconfig.json": "{}", "src/a.ts": "export function alpha() {}" });
      const first = openEngine(snapshot, { cacheDirectory: cacheDir, cacheRepositoryRoot: repoRoot, providers: [provider] });
      expect(first.facts(sourceTreeFactsKey)[0]?.declarations.some(({ name }) => name === "alpha")).toBe(true);
      clearStoreCache();
      const second = openEngine(snapshot, { cacheDirectory: cacheDir, cacheRepositoryRoot: repoRoot, providers: [provider] });
      expect(collections).toBe(2);
      expect(second.facts(sourceTreeFactsKey)[0]?.declarations.some(({ name }) => name === "alpha")).toBe(true);
    } finally {
      fs.rmSync(cacheDir, { force: true, recursive: true });
      fs.rmSync(repoRoot, { force: true, recursive: true });
    }
  });

  it("does not hydrate resolved Rust calls from the previous architecture-fact identity", async () => {
    const parser = await loadParser();
    const snapshot = snapshotFromFiles({
      "Cargo.toml": "[package]\nname = \"cache-versioning\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": "pub fn target() {} pub fn caller() { target(); }",
    });
    const cache = createMemoryStoreCache();
    const current = rust({ parser, parserKey: "cache-versioning" });
    const legacyConfigKey = current.configKey!.replace("\"rustArchitecture\":\"rust-architecture-u6-v2\"", "\"rustArchitecture\":\"u3b-v1\"");
    expect(legacyConfigKey).not.toBe(current.configKey);
    const legacy: EngineProvider = {
      ...current,
      configKey: legacyConfigKey,
      collect(files) {
        const result = current.collect(files);
        const site = result.output.entities.find(({ kind, subkind, text }) => kind === "site" && subkind === "call" && text === "target")!;
        const target = result.output.entities.find(({ kind, name }) => kind === "declaration" && name === "target")!;
        return {
          ...result,
          output: {
            ...result.output,
            collected: new Set([...result.output.collected, "relation:calls"]),
            relations: [...result.output.relations, {
              certainty: "syntax", from: site.id, kind: "calls", location: site.location, provider: "rust", resolved: true, site: site.id, to: target.id,
              attrs: { targetFile: "src/lib.rs", targetName: "target" },
            }],
          },
        };
      },
    };
    openEngine(snapshot, { cache, providers: [legacy] });
    clearStoreCache();

    let collections = 0;
    const counted: EngineProvider = {
      ...current,
      collect(files) { collections += 1; return current.collect(files); },
    };
    const result = openEngine(snapshot, { cache, providers: [counted] }).query().files("src/lib.rs")
      .sites({ kind: "call", text: "target" }).targets({ kind: "calls" }).expect(1);
    expect([collections, result.count, result.ok, result.limits.map(({ kind }) => kind)]).toEqual([1, 0, false, ["not-collected"]]);
  });

  it("uses the Git checkout root when the CLI starts below it and persists Rust disk cache", async () => {
    const repoDir = tempDir();
    const cacheDir = tempDir();
    try {
      const nested = path.join(repoDir, "packages", "app");
      fs.mkdirSync(path.join(nested, "src"), { recursive: true });
      fs.writeFileSync(path.join(nested, "tsconfig.json"), "{}");
      fs.writeFileSync(path.join(nested, "a.ts"), "export const a = 1;");
      fs.writeFileSync(path.join(nested, "src", "lib.rs"), "pub fn b() -> usize { 1 }");
      execFileSync("git", ["-C", repoDir, "init", "-q"]);
      const rejected = parseFlags(["--dir", nested, "--cache-dir", path.join(repoDir, ".arch-cache")], ["--dir", "--cache-dir"], []);
      await expect(openInput(rejected)).rejects.toThrow(/outside the analysed repository/u);

      const allowed = parseFlags(["--dir", nested, "--cache-dir", cacheDir], ["--dir", "--cache-dir"], []);
      const first = await openInput(allowed);
      expect(first.engine.query().declarations({ name: "b" }).one().name).toBe("b");
      const files = fs.readdirSync(cacheDir).filter((name) => name.endsWith(".json"));
      expect(files).toHaveLength(1);
      clearStoreCache();
      const second = await openInput(allowed);
      expect(second.engine.query().declarations({ name: "b" }).one().name).toBe("b");
      expect(fs.readdirSync(cacheDir).filter((name) => name.endsWith(".json"))).toEqual(files);
    } finally {
      fs.rmSync(repoDir, { force: true, recursive: true });
      fs.rmSync(cacheDir, { force: true, recursive: true });
    }
  });
});
