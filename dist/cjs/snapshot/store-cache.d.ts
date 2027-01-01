import type { StoreCache } from "../engine/cache";
export declare const STORE_CACHE_VERSION = 8;
/**
 * Verify that `directory` does not lie inside any analysed repository root, returning its resolved path.
 */
export declare const assertCacheDirectoryOutsideRoots: (directory: string, roots: readonly string[]) => string;
export declare const isJsonValue: (value: unknown, seen?: Set<object>) => boolean;
/**
 * Create a synchronous on-disk `StoreCache` storing `<key>.v8.gz` files inside `directory`.
 * Rejects any directory inside `excludeRoots` so caches are never written into the analysed repository.
 */
export declare const diskStoreCache: (directory: string, options: {
    readonly excludeRoots: readonly string[];
}) => StoreCache;
export declare const storeCacheFileName: (key: string) => string;
