"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.openEngine = exports.engineOver = exports.readLimits = exports.unavailable = exports.ProviderUnavailable = exports.typescript = exports.rust = exports.providerGlobs = exports.isProviderSource = void 0;
const dependency_types_1 = require("../snapshot/dependency-types");
const filesystem_1 = require("../snapshot/filesystem");
const store_cache_1 = require("../snapshot/store-cache");
const cache_1 = require("./cache");
const history_evidence_1 = require("./history-evidence");
const profile_evidence_1 = require("./profile-evidence");
const errors_1 = require("./errors");
const provider_1 = require("./provider");
var provider_2 = require("./provider");
Object.defineProperty(exports, "isProviderSource", { enumerable: true, get: function () { return provider_2.isProviderSource; } });
Object.defineProperty(exports, "providerGlobs", { enumerable: true, get: function () { return provider_2.providerGlobs; } });
var rust_provider_1 = require("./rust-provider");
Object.defineProperty(exports, "rust", { enumerable: true, get: function () { return rust_provider_1.rust; } });
const typescript_1 = require("./typescript");
var typescript_2 = require("./typescript");
Object.defineProperty(exports, "typescript", { enumerable: true, get: function () { return typescript_2.typescript; } });
const query_1 = require("./query");
/** Thrown by a provider that cannot start, such as Rust without its parser; recorded as `not-collected`. */
class ProviderUnavailable extends Error {
}
exports.ProviderUnavailable = ProviderUnavailable;
/** A provider the host could not start; its sources still count, so queries over them answer `not-collected`, never zero. */
const unavailable = (name, reason) => {
    const globs = provider_1.providerGlobs[name] ?? [];
    return {
        collect() {
            throw new ProviderUnavailable(reason);
        },
        configKey: (0, cache_1.canonicalConfigKey)({ name, reason, unavailable: true }),
        name,
        sourceGlobs: globs,
        excludedDirectories: provider_1.excluded,
        sources: (files) => (0, provider_1.universeOf)(files, globs, provider_1.excluded),
    };
};
exports.unavailable = unavailable;
const engineStores = new WeakMap();
const readLimits = (engine, provider) => (engineStores.get(engine)?.limits ?? [])
    .filter((limit) => provider === undefined || limit.provider === provider)
    .map((limit) => ({ ...limit, ...(limit.location === undefined ? {} : { location: { ...limit.location } }) }));
exports.readLimits = readLimits;
const engineOver = (store, catalogs, observer) => {
    const engine = {
        facts: (key) => catalogs.flatMap((catalog) => catalog.read(key)),
        fromJSON: (json) => query_1.Query.fromJSON(store, json, observer),
        graph: { entities: (kind) => store.ofKind(kind), relations: (kinds) => store.relations(kinds), snapshot: store.provenance.snapshot },
        query: () => new query_1.Query(store, [], observer),
        watch: (watcher) => (0, exports.engineOver)(store, catalogs, watcher),
    };
    engineStores.set(engine, store);
    return engine;
};
exports.engineOver = engineOver;
const openEngine = (input, options) => {
    const files = input instanceof filesystem_1.SnapshotFileSystem ? input
        : new filesystem_1.SnapshotFileSystem(input, options.dependencyTypes === "installed" ? (0, dependency_types_1.installedDependencyTypes)() : undefined);
    for (const provider of options.providers)
        (0, typescript_1.validateScope)(provider, files);
    const { evidence, revision } = files.snapshot;
    if (options.providers.length === 0 && evidence?.history === undefined && evidence?.profile === undefined) {
        throw new errors_1.QueryError("invalid-step", "openEngine needs at least one provider.");
    }
    const cacheEnabled = options.cache !== false;
    if (options.cacheDirectory !== undefined && options.cacheRepositoryRoot === undefined) {
        throw new Error("cacheRepositoryRoot is required with cacheDirectory.");
    }
    const diskCache = !cacheEnabled || options.cacheDirectory === undefined
        ? undefined
        : (0, store_cache_1.diskStoreCache)(options.cacheDirectory, { excludeRoots: [options.cacheRepositoryRoot] });
    const cacheKey = cacheEnabled ? (0, cache_1.storeCacheKey)(files.provenance, options.providers) : undefined;
    const customCache = options.cache !== false ? options.cache : undefined;
    if (cacheKey !== undefined) {
        const cached = (0, cache_1.resolveCachedStore)(files, cacheKey, customCache, diskCache);
        if (cached !== undefined)
            return (0, exports.engineOver)(cached.store, cached.catalogs);
    }
    const catalogs = [];
    const catalogEntries = [];
    let payloadCacheable = true;
    const outputs = options.providers.map((provider) => {
        try {
            const { catalog, factKeys, output } = provider.collect(files);
            if (factKeys === undefined || catalog.uncapturedSources !== undefined)
                payloadCacheable = false;
            catalogs.push(catalog);
            if (cacheKey !== undefined && payloadCacheable) {
                const entries = (factKeys ?? []).filter((key) => catalog.has(key)).map((key) => [key.id, catalog.read(key)]);
                if (!entries.every(([, values]) => values.every((value) => (0, store_cache_1.isJsonValue)(value))))
                    payloadCacheable = false;
                catalogEntries.push(entries);
            }
            return {
                ...output,
                sourceGlobs: provider.sourceGlobs ?? provider_1.providerGlobs[provider.name],
                excludedDirectories: provider.excludedDirectories ?? provider_1.excluded,
            };
        }
        catch (error) {
            if (provider.fatalOnError && !(error instanceof ProviderUnavailable))
                throw error;
            if ((0, typescript_1.isScoped)(provider))
                payloadCacheable = false;
            // A provider that cannot collect leaves its families uncollected, so queries into it say not-collected rather than zero.
            const kind = error instanceof ProviderUnavailable ? "not-collected" : "parse-error";
            return {
                collected: new Set(), entities: [], limits: [{ detail: error.message, kind, provider: provider.name }],
                provider: provider.name, relations: [], universe: provider.sources(files),
                sourceGlobs: provider.sourceGlobs ?? provider_1.providerGlobs[provider.name],
                excludedDirectories: provider.excludedDirectories ?? provider_1.excluded,
            };
        }
    });
    const unavailableEvidence = (provider, family, detail) => {
        const limit = { detail, kind: "not-collected", provider };
        return { provider, collected: new Set([family]), universe: [], entities: [], relations: [], limits: [limit],
            limitFamilies: new Map([[limit, [family]]]) };
    };
    const { history, profile } = evidence ?? {};
    if (history !== undefined) {
        try {
            if (!revision || history.head !== revision)
                throw new Error("Captured history head does not match the source revision.");
            outputs.push((0, history_evidence_1.historyEvidence)(history, files.listFiles()));
        }
        catch (error) {
            outputs.push(unavailableEvidence("git-history", "git-history-by-file", error.message));
        }
    }
    if (profile !== undefined)
        outputs.push(!revision || profile.revision !== revision
            ? unavailableEvidence("cpu-profile", "cpu-profile-by-function", "CPU profile revision does not match the source revision.")
            : (0, profile_evidence_1.profileEvidence)(profile, outputs.filter(({ provider }) => provider === "typescript"), files.snapshot.files));
    const store = (0, cache_1.buildStoreFromOutputs)(files, outputs);
    if (cacheKey !== undefined && payloadCacheable) {
        (0, cache_1.persistCachedStore)(files, cacheKey, { catalogs, store }, outputs, catalogEntries, customCache, diskCache);
    }
    return (0, exports.engineOver)(store, catalogs);
};
exports.openEngine = openEngine;
