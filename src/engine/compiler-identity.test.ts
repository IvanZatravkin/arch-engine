import { expect, it, jest } from "@jest/globals";

import { snapshotFromFiles } from "../snapshot";
import { loadTs7Libraries } from "../snapshot/ts7-libraries";
import {
  compilerIdentity, createMemoryStoreCache, openEngine, typescript, type CachedStorePayload, type StoreCache,
} from "./index";

const snapshot = snapshotFromFiles({ "tsconfig.json": "{}", "app.ts": "export function app() { return 1; }" });
const currentPolicy = "typescript-v4;facts/8;workspace-resolver/3;signature-printer/4;review-evidence/5";

it("keys TypeScript facts on the installed native producer before opening a store", () => {
  const identity = compilerIdentity();
  expect(identity).toContain(loadTs7Libraries().identity!);
  expect(identity).not.toMatch(/ts-morph|typescript\/6\./u);
  expect(identity).toContain(currentPolicy);
  const provider = typescript({ mode: "review" });
  expect(JSON.parse(provider.configKey!)).toMatchObject({
    compilerIdentity: identity, factsVersion: 8, name: "typescript-v4",
  });
});

it.each([
  "ts-morph/28.0.0;typescript/6.0.2;typescript-v3;facts/7;workspace-resolver/2;signature-printer/3;review-evidence/4",
  "typescript-v3;facts/7;workspace-resolver/2;signature-printer/3;review-evidence/4",
  "typescript-v4;facts/8;workspace-resolver/1;signature-printer/1;review-evidence/2",
  "typescript-v4;facts/8;workspace-resolver/2;signature-printer/2;review-evidence/3",
])("isolates v8 memory entries from prior identity %s", (prior) => {
  const provider = typescript({ tsconfig: "tsconfig.json" });
  const oldKey = provider.configKey!.replace(currentPolicy, prior);
  expect(oldKey).not.toBe(provider.configKey);
  const previous = { ...provider, configKey: oldKey };
  const cache = createMemoryStoreCache();
  const set = jest.spyOn(cache, "set");
  for (const current of [previous, provider, previous, provider]) openEngine(snapshot, { providers: [current], cache });
  expect(set).toHaveBeenCalledTimes(2);
  expect(set.mock.calls[0][0]).not.toBe(set.mock.calls[1][0]);
});

it("rejects a v7 payload returned at the current key in both memory and custom caches", () => {
  const provider = typescript({ tsconfig: "tsconfig.json" });
  const memory = createMemoryStoreCache();
  const stale = (key: string) => ({ key, v: 7, outputs: [], catalogs: [] } as unknown as CachedStorePayload);
  memory.set("legacy", stale("legacy"));
  expect(memory.get("legacy")).toBeUndefined();
  const cache: StoreCache = { get: (key) => memory.get(key) ?? stale(key), set: memory.set };
  const set = jest.spyOn(cache, "set");
  for (let pass = 0; pass < 2; pass++) {
    const engine = openEngine(snapshot, { providers: [provider], cache });
    expect(engine.query().declarations({ name: "app" }).one().name).toBe("app");
  }
  expect(set).toHaveBeenCalledTimes(1);
  expect(set.mock.calls[0][1].v).toBe(8);
});

it("bypasses both reads and writes when a compiler can run but cannot be identified", () => {
  const libraries = loadTs7Libraries();
  const cache = createMemoryStoreCache();
  const get = jest.spyOn(cache, "get");
  const set = jest.spyOn(cache, "set");
  try {
    jest.isolateModules(() => {
      jest.doMock("../snapshot/ts7-libraries", () => ({
        loadTs7Libraries: () => ({ ...libraries, identity: undefined }),
      }));
      const engine = require("./index") as typeof import("./index");
      const provider = engine.typescript({ tsconfig: "tsconfig.json" });
      const collect = jest.spyOn(provider, "collect");
      expect(engine.compilerIdentity()).toBeUndefined();
      expect(provider.configKey).toBeUndefined();
      engine.openEngine(snapshot, { providers: [provider], cache });
      engine.openEngine(snapshot, { providers: [provider] });
      engine.openEngine(snapshot, { providers: [provider] });
      expect(collect).toHaveBeenCalledTimes(3);
      expect(get).not.toHaveBeenCalled();
      expect(set).not.toHaveBeenCalled();
    });
  } finally {
    jest.dontMock("../snapshot/ts7-libraries");
  }
});

it("bypasses caching and surfaces the error when the native platform package cannot load", () => {
  const unavailableError = "Cannot load TypeScript 7.1.2. Install its optional dependency @typescript/typescript-test-x64@7.1.2 with its libraries.";
  const cache = createMemoryStoreCache();
  const get = jest.spyOn(cache, "get");
  const set = jest.spyOn(cache, "set");
  try {
    jest.isolateModules(() => {
      jest.doMock("../snapshot/ts7-libraries", () => ({
        loadTs7Libraries: () => { throw new Error(unavailableError); },
      }));
      const engine = require("./index") as typeof import("./index");
      const provider = engine.typescript({ mode: "review" });
      const collect = jest.spyOn(provider, "collect");
      expect(engine.compilerIdentity()).toBeUndefined();
      expect(provider.configKey).toBeUndefined();
      expect(() => engine.openEngine(snapshot, { providers: [provider], cache })).toThrow(unavailableError);
      expect(collect).toHaveBeenCalledTimes(1);
      expect(get).not.toHaveBeenCalled();
      expect(set).not.toHaveBeenCalled();
    });
  } finally {
    jest.dontMock("../snapshot/ts7-libraries");
  }
});
