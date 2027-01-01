/** Purpose: Cache normalised provider outputs and stores per snapshot fingerprint and provider configuration. */
import { createHash } from "node:crypto";
import path from "node:path";

import type { FactCatalog, FactKey } from "../querying";
import type { FactProvenance, SnapshotFileSystem } from "../snapshot";
import { STORE_CACHE_VERSION } from "../snapshot/store-cache";

import { Store, type ProviderOutput } from "./store";
import type { Entity, Limit, LimitScope, Relation } from "./schema";

export interface CachedProviderPayload {
  readonly provider: string;
  readonly entities: readonly Entity[];
  readonly relations: readonly Relation[];
  readonly limits: readonly Limit[];
  readonly limitFamilies?: readonly (readonly [number, readonly string[]])[];
  readonly limitScopes?: readonly (readonly [number, LimitScope])[];
  readonly collected: readonly string[];
  readonly sourceGlobs?: readonly string[];
  readonly excludedDirectories?: readonly string[];
  readonly universe: readonly string[];
}

export type CachedCatalogEntries = readonly (readonly [string, readonly unknown[]])[];

export interface CachedStorePayload {
  readonly v: typeof STORE_CACHE_VERSION;
  readonly key: string;
  readonly outputs: readonly CachedProviderPayload[];
  readonly catalogs: readonly CachedCatalogEntries[];
}

export interface StoreCache {
  get(key: string): CachedStorePayload | undefined;
  set(key: string, payload: CachedStorePayload): void;
  clear?(): void;
}

export interface ProviderCacheDescriptor {
  readonly name: string;
  readonly configKey?: string;
  sources(files: SnapshotFileSystem): readonly string[];
}

const DEFAULT_MEMORY_LIMIT = 16;

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== "object" || value === null) return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => [key, canonical(record[key])]),
  );
};

export const canonicalConfigKey = (value: unknown): string => JSON.stringify(canonical(value));

/**
 * Compute the cache key from snapshot fingerprint, dependency resolution mode, and ordered provider configurations.
 * Returns undefined when caching must be bypassed (installed dependency types or any provider without a stable configKey).
 */
export const storeCacheKey = (
  provenance: FactProvenance,
  providers: readonly ProviderCacheDescriptor[],
): string | undefined => {
  if (provenance.dependencyTypes === "installed" || providers.some(({ configKey }) => configKey === undefined)) return undefined;
  const providerKeys = providers.map(({ configKey }) => configKey!);
  const payload = {
    dependencyTypes: provenance.dependencyTypes,
    fingerprint: provenance.snapshot.fingerprint,
    providers: providerKeys,
    root: provenance.snapshot.root,
    v: STORE_CACHE_VERSION,
    ...(provenance.snapshot.captureDigests === undefined ? {} : {
      captureDigests: provenance.snapshot.captureDigests, revision: provenance.snapshot.revision, evidenceVersion: 1,
    }),
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
};

export const serialiseProviderOutput = (output: ProviderOutput): CachedProviderPayload => {
  const limitIndex = new Map<Limit, number>(output.limits.map((limit, index) => [limit, index]));
  const limitFamilies = [...(output.limitFamilies ?? [])].flatMap(([limit, families]): readonly (readonly [number, readonly string[]])[] => {
    const index = limitIndex.get(limit);
    return index === undefined ? [] : [[index, [...families]]];
  });
  const limitScopes = [...(output.limitScopes ?? [])].flatMap(([limit, scope]): readonly (readonly [number, LimitScope])[] => {
    const index = limitIndex.get(limit);
    return index === undefined ? [] : [[index, scope]];
  });
  return {
    collected: [...output.collected].sort(),
    entities: output.entities,
    ...(limitFamilies.length > 0 ? { limitFamilies } : {}),
    ...(limitScopes.length > 0 ? { limitScopes } : {}),
    limits: output.limits,
    provider: output.provider,
    relations: output.relations,
    ...(output.sourceGlobs === undefined ? {} : { sourceGlobs: output.sourceGlobs }),
    ...(output.excludedDirectories === undefined ? {} : { excludedDirectories: output.excludedDirectories }),
    universe: output.universe,
  };
};

export const deserialiseProviderOutput = (payload: CachedProviderPayload): ProviderOutput => {
  const limitFamilies = new Map<Limit, readonly string[]>();
  const limitScopes = new Map<Limit, LimitScope>();
  for (const [index, families] of payload.limitFamilies ?? []) {
    const limit = payload.limits[index];
    if (limit !== undefined) limitFamilies.set(limit, families);
  }
  for (const [index, scope] of payload.limitScopes ?? []) {
    const limit = payload.limits[index];
    if (limit !== undefined) limitScopes.set(limit, scope);
  }
  return {
    collected: new Set(payload.collected),
    entities: payload.entities,
    ...(limitFamilies.size > 0 ? { limitFamilies } : {}),
    ...(limitScopes.size > 0 ? { limitScopes } : {}),
    limits: payload.limits,
    provider: payload.provider,
    relations: payload.relations,
    ...(payload.sourceGlobs === undefined ? {} : { sourceGlobs: payload.sourceGlobs }),
    ...(payload.excludedDirectories === undefined ? {} : { excludedDirectories: payload.excludedDirectories }),
    universe: payload.universe,
  };
};

export const catalogFromEntries = (
  provenance: FactProvenance,
  entries: CachedCatalogEntries,
): FactCatalog => {
  const map = new Map<string, readonly unknown[]>(entries);
  return {
    has: (key: FactKey<unknown>) => map.has(key.id),
    provenance,
    read: <TFact>(key: FactKey<TFact>): readonly TFact[] => (map.get(key.id) ?? []) as readonly TFact[],
  };
};

/** Bounded in-memory LRU cache keyed by store cache key. */
export const createMemoryStoreCache = (maxEntries = DEFAULT_MEMORY_LIMIT): StoreCache => {
  const entries = new Map<string, CachedStorePayload>();
  return {
    clear() {
      entries.clear();
    },
    get(key) {
      const hit = entries.get(key);
      if (hit?.v !== STORE_CACHE_VERSION || hit.key !== key) return undefined;
      entries.delete(key);
      entries.set(key, hit);
      return hit;
    },
    set(key, payload) {
      if (maxEntries <= 0) return;
      entries.delete(key);
      entries.set(key, payload);
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
  };
};

interface CachedStoreInstance {
  readonly store: Store;
  readonly catalogs: readonly FactCatalog[];
}

const processPayloadCache = createMemoryStoreCache(DEFAULT_MEMORY_LIMIT);
const processStoreInstances = new Map<string, CachedStoreInstance>();

const provenanceIdentity = ({ dependencyTypes, snapshot }: FactProvenance): string =>
  JSON.stringify([snapshot.fingerprint, snapshot.label, snapshot.revision ?? "", snapshot.root, snapshot.source, dependencyTypes]);

export const getProcessCachedPayload = (key: string): CachedStorePayload | undefined => processPayloadCache.get(key);

export const setProcessCachedPayload = (key: string, payload: CachedStorePayload): void => {
  processPayloadCache.set(key, payload);
};

export const getProcessCachedStore = (key: string, provenance: FactProvenance): CachedStoreInstance | undefined => {
  const fullKey = `${key}\0${provenanceIdentity(provenance)}`;
  const hit = processStoreInstances.get(fullKey);
  if (hit === undefined) return undefined;
  processStoreInstances.delete(fullKey);
  processStoreInstances.set(fullKey, hit);
  return hit;
};

export const setProcessCachedStore = (key: string, provenance: FactProvenance, instance: CachedStoreInstance): void => {
  const fullKey = `${key}\0${provenanceIdentity(provenance)}`;
  processStoreInstances.delete(fullKey);
  processStoreInstances.set(fullKey, instance);
  while (processStoreInstances.size > DEFAULT_MEMORY_LIMIT) {
    const oldest = processStoreInstances.keys().next().value;
    if (oldest === undefined) break;
    processStoreInstances.delete(oldest);
  }
};

export const clearStoreCache = (): void => {
  processPayloadCache.clear?.();
  processStoreInstances.clear();
};

const repositoryEntities = (files: SnapshotFileSystem, moduleFiles: ReadonlySet<string>): Entity[] =>
  files.listFiles().filter((filePath) => !moduleFiles.has(filePath)).map((filePath) => ({
    attrs: { captured: files.text(filePath) !== undefined },
    certainty: "syntax", id: `repository:file:${filePath}`, kind: "file", location: { column: 1, file: filePath, line: 1 },
    name: path.posix.basename(filePath), provider: "repository", qualifiedName: filePath, subkind: path.posix.extname(filePath).slice(1) || "file",
  }));

export const buildStoreFromOutputs = (files: SnapshotFileSystem, outputs: readonly ProviderOutput[]): Store => {
  const moduleFiles = new Set(outputs.flatMap(({ entities }) => entities.filter(({ kind }) => kind === "module").map(({ location }) => location.file)));
  return new Store(outputs, files.provenance, () => repositoryEntities(files, moduleFiles));
};

const hydratePayload = (files: SnapshotFileSystem, cacheKey: string, payload: CachedStorePayload): CachedStoreInstance | undefined => {
  if (payload.v !== STORE_CACHE_VERSION || payload.key !== cacheKey) return undefined;
  try {
    const outputs = payload.outputs.map(deserialiseProviderOutput);
    const catalogs = payload.catalogs.map((entries) => catalogFromEntries(files.provenance, entries));
    return { catalogs, store: buildStoreFromOutputs(files, outputs) };
  } catch {
    return undefined;
  }
};

export const resolveCachedStore = (
  files: SnapshotFileSystem,
  cacheKey: string,
  cache: StoreCache | undefined,
  diskCache: StoreCache | undefined,
): CachedStoreInstance | undefined => {
  if (cache === undefined) {
    const reused = getProcessCachedStore(cacheKey, files.provenance);
    if (reused !== undefined) {
      const payload = getProcessCachedPayload(cacheKey);
      if (payload !== undefined) diskCache?.set(cacheKey, payload);
      return reused;
    }
    const memoryPayload = getProcessCachedPayload(cacheKey);
    const fromMemory = memoryPayload === undefined ? undefined : hydratePayload(files, cacheKey, memoryPayload);
    if (fromMemory !== undefined && memoryPayload !== undefined) {
      setProcessCachedStore(cacheKey, files.provenance, fromMemory);
      diskCache?.set(cacheKey, memoryPayload);
      return fromMemory;
    }
    const diskPayload = diskCache?.get(cacheKey);
    const fromDisk = diskPayload === undefined ? undefined : hydratePayload(files, cacheKey, diskPayload);
    if (fromDisk !== undefined && diskPayload !== undefined) {
      setProcessCachedPayload(cacheKey, diskPayload);
      setProcessCachedStore(cacheKey, files.provenance, fromDisk);
      return fromDisk;
    }
    return undefined;
  }
  const customPayload = cache.get(cacheKey) ?? diskCache?.get(cacheKey);
  const fromCustom = customPayload === undefined ? undefined : hydratePayload(files, cacheKey, customPayload);
  if (fromCustom !== undefined && customPayload !== undefined) diskCache?.set(cacheKey, customPayload);
  return fromCustom;
};

export const persistCachedStore = (
  files: SnapshotFileSystem,
  cacheKey: string,
  instance: CachedStoreInstance,
  outputs: readonly ProviderOutput[],
  catalogEntries: readonly CachedCatalogEntries[],
  cache: StoreCache | undefined,
  diskCache: StoreCache | undefined,
): void => {
  const payload: CachedStorePayload = {
    catalogs: catalogEntries,
    key: cacheKey,
    outputs: outputs.map(serialiseProviderOutput),
    v: STORE_CACHE_VERSION,
  };
  if (cache === undefined) {
    setProcessCachedPayload(cacheKey, payload);
    setProcessCachedStore(cacheKey, files.provenance, instance);
  } else {
    cache.set(cacheKey, payload);
  }
  diskCache?.set(cacheKey, payload);
};
