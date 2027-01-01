import type { FactCatalog } from "../querying";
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
export declare const canonicalConfigKey: (value: unknown) => string;
/**
 * Compute the cache key from snapshot fingerprint, dependency resolution mode, and ordered provider configurations.
 * Returns undefined when caching must be bypassed (installed dependency types or any provider without a stable configKey).
 */
export declare const storeCacheKey: (provenance: FactProvenance, providers: readonly ProviderCacheDescriptor[]) => string | undefined;
export declare const serialiseProviderOutput: (output: ProviderOutput) => CachedProviderPayload;
export declare const deserialiseProviderOutput: (payload: CachedProviderPayload) => ProviderOutput;
export declare const catalogFromEntries: (provenance: FactProvenance, entries: CachedCatalogEntries) => FactCatalog;
/** Bounded in-memory LRU cache keyed by store cache key. */
export declare const createMemoryStoreCache: (maxEntries?: number) => StoreCache;
interface CachedStoreInstance {
    readonly store: Store;
    readonly catalogs: readonly FactCatalog[];
}
export declare const getProcessCachedPayload: (key: string) => CachedStorePayload | undefined;
export declare const setProcessCachedPayload: (key: string, payload: CachedStorePayload) => void;
export declare const getProcessCachedStore: (key: string, provenance: FactProvenance) => CachedStoreInstance | undefined;
export declare const setProcessCachedStore: (key: string, provenance: FactProvenance, instance: CachedStoreInstance) => void;
export declare const clearStoreCache: () => void;
export declare const buildStoreFromOutputs: (files: SnapshotFileSystem, outputs: readonly ProviderOutput[]) => Store;
export declare const resolveCachedStore: (files: SnapshotFileSystem, cacheKey: string, cache: StoreCache | undefined, diskCache: StoreCache | undefined) => CachedStoreInstance | undefined;
export declare const persistCachedStore: (files: SnapshotFileSystem, cacheKey: string, instance: CachedStoreInstance, outputs: readonly ProviderOutput[], catalogEntries: readonly CachedCatalogEntries[], cache: StoreCache | undefined, diskCache: StoreCache | undefined) => void;
export {};
