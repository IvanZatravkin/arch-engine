"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectExtensions = exports.extensionIds = exports.supportSourceRequests = exports.queryOf = exports.engineExtension = void 0;
const engineExtension = (query, normalise, cacheKey, supportSources) => ({
    ...(cacheKey === undefined ? {} : { cacheKey }),
    normalise: (catalog, base) => normalise(catalog.read(query.key), base),
    ...(supportSources === undefined ? {} : { supportSources }),
    query,
});
exports.engineExtension = engineExtension;
const isEngineExtension = (extension) => "query" in extension && "normalise" in extension;
const queryOf = (extension) => isEngineExtension(extension) ? extension.query : extension;
exports.queryOf = queryOf;
const supportSourceRequests = (extensions, files) => extensions.flatMap((extension) => isEngineExtension(extension) ? (extension.supportSources?.(files) ?? []).map((file) => ({ extension, file })) : []);
exports.supportSourceRequests = supportSourceRequests;
const extensionIds = (extensions) => {
    const result = [];
    for (const ext of extensions ?? []) {
        if (isEngineExtension(ext)) {
            if (ext.query.cacheKey === undefined || ext.cacheKey === undefined)
                return undefined;
            result.push([ext.query.key.id, ext.query.cacheKey, ext.cacheKey]);
        }
        else {
            if (ext.cacheKey === undefined)
                return undefined;
            result.push([ext.key.id, ext.cacheKey]);
        }
    }
    return result;
};
exports.extensionIds = extensionIds;
const collectExtensions = (extensions, catalog, base, supportFailures = []) => {
    const normalisers = extensions.filter(isEngineExtension);
    if (normalisers.length === 0)
        return base;
    const additions = normalisers.map((extension) => ({ addition: extension.normalise(catalog, base), extension }));
    const limitFamilies = new Map(base.limitFamilies);
    const limitScopes = new Map(base.limitScopes);
    const limits = [...base.limits];
    for (const { addition, extension } of additions) {
        for (const limit of addition.limits ?? []) {
            const scoped = { ...limit, ...(limit.provider === undefined ? { provider: base.provider } : {}) };
            limits.push(scoped);
            const scope = addition.limitScopes?.get(limit);
            if (scope === undefined)
                limitFamilies.set(scoped, addition.families);
            else
                limitScopes.set(scoped, scope);
        }
        for (const failure of supportFailures.filter(({ extension: owner }) => owner === extension)) {
            const scoped = {
                detail: `Support source ${failure.file} could not be registered: ${failure.detail}`,
                kind: "not-collected",
                location: { file: failure.file },
                provider: base.provider,
            };
            limits.push(scoped);
            limitScopes.set(scoped, { families: addition.families, paths: [failure.file] });
        }
    }
    const families = additions.flatMap(({ addition }) => addition.families);
    return {
        ...base,
        collected: new Set([...base.collected, ...families]),
        entities: [...base.entities, ...additions.flatMap(({ addition }) => addition.entities)],
        limitFamilies,
        limitScopes,
        limits,
        relations: [...base.relations, ...additions.flatMap(({ addition }) => addition.relations)],
    };
};
exports.collectExtensions = collectExtensions;
