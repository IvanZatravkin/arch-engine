"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createTreeSitterProvider = exports.treeSitterFactsKey = void 0;
/** Purpose: Build an EngineProvider from a tree-sitter language table row and loaded runtime. */
const source_globs_1 = require("../core/source-globs");
const cache_1 = require("../engine/cache");
const open_1 = require("../engine/open");
const provider_1 = require("../engine/provider");
const querying_1 = require("../querying");
const collect_1 = require("./collect");
const normalise_1 = require("./normalise");
const factKeyCache = new Map();
const treeSitterFactsKey = (factsKey) => {
    let key = factKeyCache.get(factsKey);
    if (key === undefined) {
        key = (0, querying_1.defineFactKey)(factsKey);
        factKeyCache.set(factsKey, key);
    }
    return key;
};
exports.treeSitterFactsKey = treeSitterFactsKey;
const contextFor = (files, sourceModules) => ({
    files, layers: [], session: undefined, rootDirectory: files.root, sourceModules, sourceRoots: ["."],
});
const collectQuery = (row, runtime, key) => ({
    key,
    collect(context) {
        return context.sourceModules.flatMap(({ filePath }) => {
            const text = context.files.text(filePath);
            return text === undefined ? [] : [(0, collect_1.collectTreeSitterFile)(row, runtime, filePath, text)];
        });
    },
});
const createTreeSitterProvider = (row, options) => {
    const globs = options?.globs ?? row.language.sourceGlobs;
    const skip = options?.excludedDirectories ?? provider_1.excluded;
    const runtime = options?.runtime;
    const key = (0, exports.treeSitterFactsKey)(row.factsKey);
    const resolverVersion = row.resolver === undefined ? "" : `:${row.resolver.version}`;
    const normaliserVersion = row.language.id === "go" ? "v3" : row.language.id === "python" ? "v2" : "v1";
    const configKey = runtime === undefined
        ? (0, cache_1.canonicalConfigKey)({ name: row.language.id, selectionVersion: source_globs_1.SOURCE_SELECTION_VERSION, unavailable: true, version: "v1" })
        : (0, cache_1.canonicalConfigKey)({
            excludedDirectories: skip,
            globs,
            id: `${row.language.id}:${runtime.grammarSha256}:${runtime.querySha256}:${normaliserVersion}${resolverVersion}`,
            selectionVersion: source_globs_1.SOURCE_SELECTION_VERSION,
        });
    return {
        collect(files) {
            if (runtime === undefined) {
                throw new open_1.ProviderUnavailable(`${row.language.displayName} tree-sitter runtime was not loaded.`);
            }
            const universe = (0, provider_1.universeOf)(files, globs, skip);
            const sourceModules = universe
                .filter((filePath) => files.text(filePath) !== undefined)
                .map((filePath) => ({ filePath, kind: "production" }));
            const catalog = (0, querying_1.collectFactCatalog)(contextFor(files, sourceModules), [collectQuery(row, runtime, key)]);
            return {
                catalog, factKeys: [key],
                output: (0, normalise_1.normaliseTreeSitter)(row.language.id, catalog.read(key), universe, files.snapshot.files, row.resolver),
            };
        },
        configKey,
        excludedDirectories: skip,
        name: row.language.id,
        sourceGlobs: globs,
        sources: (files) => (0, provider_1.universeOf)(files, globs, skip),
    };
};
exports.createTreeSitterProvider = createTreeSitterProvider;
