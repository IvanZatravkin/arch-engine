"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.persistCachedStore = exports.resolveCachedStore = exports.buildStoreFromOutputs = exports.clearStoreCache = exports.setProcessCachedStore = exports.getProcessCachedStore = exports.setProcessCachedPayload = exports.getProcessCachedPayload = exports.createMemoryStoreCache = exports.catalogFromEntries = exports.deserialiseProviderOutput = exports.serialiseProviderOutput = exports.storeCacheKey = exports.canonicalConfigKey = void 0;
/** Purpose: Cache normalised provider outputs and stores per snapshot fingerprint and provider configuration. */
const node_crypto_1 = require("node:crypto");
const node_path_1 = __importDefault(require("node:path"));
const store_cache_1 = require("../snapshot/store-cache");
const store_1 = require("./store");
const DEFAULT_MEMORY_LIMIT = 16;
const canonical = (value) => {
    if (Array.isArray(value))
        return value.map(canonical);
    if (typeof value !== "object" || value === null)
        return value;
    const record = value;
    return Object.fromEntries(Object.keys(record)
        .sort()
        .filter((key) => record[key] !== undefined)
        .map((key) => [key, canonical(record[key])]));
};
const canonicalConfigKey = (value) => JSON.stringify(canonical(value));
exports.canonicalConfigKey = canonicalConfigKey;
/**
 * Compute the cache key from snapshot fingerprint, dependency resolution mode, and ordered provider configurations.
 * Returns undefined when caching must be bypassed (installed dependency types or any provider without a stable configKey).
 */
const storeCacheKey = (provenance, providers) => {
    if (provenance.dependencyTypes === "installed" || providers.some(({ configKey }) => configKey === undefined))
        return undefined;
    const providerKeys = providers.map(({ configKey }) => configKey);
    const payload = {
        dependencyTypes: provenance.dependencyTypes,
        fingerprint: provenance.snapshot.fingerprint,
        providers: providerKeys,
        root: provenance.snapshot.root,
        v: store_cache_1.STORE_CACHE_VERSION,
        ...(provenance.snapshot.captureDigests === undefined ? {} : {
            captureDigests: provenance.snapshot.captureDigests, revision: provenance.snapshot.revision, evidenceVersion: 1,
        }),
    };
    return (0, node_crypto_1.createHash)("sha256").update(JSON.stringify(payload)).digest("hex");
};
exports.storeCacheKey = storeCacheKey;
const serialiseProviderOutput = (output) => {
    const limitIndex = new Map(output.limits.map((limit, index) => [limit, index]));
    const limitFamilies = [...(output.limitFamilies ?? [])].flatMap(([limit, families]) => {
        const index = limitIndex.get(limit);
        return index === undefined ? [] : [[index, [...families]]];
    });
    const limitScopes = [...(output.limitScopes ?? [])].flatMap(([limit, scope]) => {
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
exports.serialiseProviderOutput = serialiseProviderOutput;
const deserialiseProviderOutput = (payload) => {
    const limitFamilies = new Map();
    const limitScopes = new Map();
    for (const [index, families] of payload.limitFamilies ?? []) {
        const limit = payload.limits[index];
        if (limit !== undefined)
            limitFamilies.set(limit, families);
    }
    for (const [index, scope] of payload.limitScopes ?? []) {
        const limit = payload.limits[index];
        if (limit !== undefined)
            limitScopes.set(limit, scope);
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
exports.deserialiseProviderOutput = deserialiseProviderOutput;
const catalogFromEntries = (provenance, entries) => {
    const map = new Map(entries);
    return {
        has: (key) => map.has(key.id),
        provenance,
        read: (key) => (map.get(key.id) ?? []),
    };
};
exports.catalogFromEntries = catalogFromEntries;
/** Bounded in-memory LRU cache keyed by store cache key. */
const createMemoryStoreCache = (maxEntries = DEFAULT_MEMORY_LIMIT) => {
    const entries = new Map();
    return {
        clear() {
            entries.clear();
        },
        get(key) {
            const hit = entries.get(key);
            if (hit?.v !== store_cache_1.STORE_CACHE_VERSION || hit.key !== key)
                return undefined;
            entries.delete(key);
            entries.set(key, hit);
            return hit;
        },
        set(key, payload) {
            if (maxEntries <= 0)
                return;
            entries.delete(key);
            entries.set(key, payload);
            while (entries.size > maxEntries) {
                const oldest = entries.keys().next().value;
                if (oldest === undefined)
                    break;
                entries.delete(oldest);
            }
        },
    };
};
exports.createMemoryStoreCache = createMemoryStoreCache;
const processPayloadCache = (0, exports.createMemoryStoreCache)(DEFAULT_MEMORY_LIMIT);
const processStoreInstances = new Map();
const provenanceIdentity = ({ dependencyTypes, snapshot }) => JSON.stringify([snapshot.fingerprint, snapshot.label, snapshot.revision ?? "", snapshot.root, snapshot.source, dependencyTypes]);
const getProcessCachedPayload = (key) => processPayloadCache.get(key);
exports.getProcessCachedPayload = getProcessCachedPayload;
const setProcessCachedPayload = (key, payload) => {
    processPayloadCache.set(key, payload);
};
exports.setProcessCachedPayload = setProcessCachedPayload;
const getProcessCachedStore = (key, provenance) => {
    const fullKey = `${key}\0${provenanceIdentity(provenance)}`;
    const hit = processStoreInstances.get(fullKey);
    if (hit === undefined)
        return undefined;
    processStoreInstances.delete(fullKey);
    processStoreInstances.set(fullKey, hit);
    return hit;
};
exports.getProcessCachedStore = getProcessCachedStore;
const setProcessCachedStore = (key, provenance, instance) => {
    const fullKey = `${key}\0${provenanceIdentity(provenance)}`;
    processStoreInstances.delete(fullKey);
    processStoreInstances.set(fullKey, instance);
    while (processStoreInstances.size > DEFAULT_MEMORY_LIMIT) {
        const oldest = processStoreInstances.keys().next().value;
        if (oldest === undefined)
            break;
        processStoreInstances.delete(oldest);
    }
};
exports.setProcessCachedStore = setProcessCachedStore;
const clearStoreCache = () => {
    processPayloadCache.clear?.();
    processStoreInstances.clear();
};
exports.clearStoreCache = clearStoreCache;
const repositoryEntities = (files, moduleFiles) => files.listFiles().filter((filePath) => !moduleFiles.has(filePath)).map((filePath) => ({
    attrs: { captured: files.text(filePath) !== undefined },
    certainty: "syntax", id: `repository:file:${filePath}`, kind: "file", location: { column: 1, file: filePath, line: 1 },
    name: node_path_1.default.posix.basename(filePath), provider: "repository", qualifiedName: filePath, subkind: node_path_1.default.posix.extname(filePath).slice(1) || "file",
}));
const buildStoreFromOutputs = (files, outputs) => {
    const moduleFiles = new Set(outputs.flatMap(({ entities }) => entities.filter(({ kind }) => kind === "module").map(({ location }) => location.file)));
    return new store_1.Store(outputs, files.provenance, () => repositoryEntities(files, moduleFiles));
};
exports.buildStoreFromOutputs = buildStoreFromOutputs;
const hydratePayload = (files, cacheKey, payload) => {
    if (payload.v !== store_cache_1.STORE_CACHE_VERSION || payload.key !== cacheKey)
        return undefined;
    try {
        const outputs = payload.outputs.map(exports.deserialiseProviderOutput);
        const catalogs = payload.catalogs.map((entries) => (0, exports.catalogFromEntries)(files.provenance, entries));
        return { catalogs, store: (0, exports.buildStoreFromOutputs)(files, outputs) };
    }
    catch {
        return undefined;
    }
};
const resolveCachedStore = (files, cacheKey, cache, diskCache) => {
    if (cache === undefined) {
        const reused = (0, exports.getProcessCachedStore)(cacheKey, files.provenance);
        if (reused !== undefined) {
            const payload = (0, exports.getProcessCachedPayload)(cacheKey);
            if (payload !== undefined)
                diskCache?.set(cacheKey, payload);
            return reused;
        }
        const memoryPayload = (0, exports.getProcessCachedPayload)(cacheKey);
        const fromMemory = memoryPayload === undefined ? undefined : hydratePayload(files, cacheKey, memoryPayload);
        if (fromMemory !== undefined && memoryPayload !== undefined) {
            (0, exports.setProcessCachedStore)(cacheKey, files.provenance, fromMemory);
            diskCache?.set(cacheKey, memoryPayload);
            return fromMemory;
        }
        const diskPayload = diskCache?.get(cacheKey);
        const fromDisk = diskPayload === undefined ? undefined : hydratePayload(files, cacheKey, diskPayload);
        if (fromDisk !== undefined && diskPayload !== undefined) {
            (0, exports.setProcessCachedPayload)(cacheKey, diskPayload);
            (0, exports.setProcessCachedStore)(cacheKey, files.provenance, fromDisk);
            return fromDisk;
        }
        return undefined;
    }
    const customPayload = cache.get(cacheKey) ?? diskCache?.get(cacheKey);
    const fromCustom = customPayload === undefined ? undefined : hydratePayload(files, cacheKey, customPayload);
    if (fromCustom !== undefined && customPayload !== undefined)
        diskCache?.set(cacheKey, customPayload);
    return fromCustom;
};
exports.resolveCachedStore = resolveCachedStore;
const persistCachedStore = (files, cacheKey, instance, outputs, catalogEntries, cache, diskCache) => {
    const payload = {
        catalogs: catalogEntries,
        key: cacheKey,
        outputs: outputs.map(exports.serialiseProviderOutput),
        v: store_cache_1.STORE_CACHE_VERSION,
    };
    if (cache === undefined) {
        (0, exports.setProcessCachedPayload)(cacheKey, payload);
        (0, exports.setProcessCachedStore)(cacheKey, files.provenance, instance);
    }
    else {
        cache.set(cacheKey, payload);
    }
    diskCache?.set(cacheKey, payload);
};
exports.persistCachedStore = persistCachedStore;
