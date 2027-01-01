"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.wgsl = void 0;
/** Purpose: Collect the WGSL query catalog and normalized output for the engine provider registry. */
const querying_1 = require("../querying");
const cache_1 = require("../engine/cache");
const source_globs_1 = require("../core/source-globs");
const facts_1 = require("./facts");
const normalise_1 = require("./normalise");
const defaultGlobs = ["**/*.{wgsl,wesl}"];
const defaultExcludedDirectories = ["dist", "target"];
const contextFlags = {
    collectCommonJs: true, includeEndPositions: true, includeHeritageKinds: true, includeNestedDeclarations: true,
    includeOutOfScopeEdges: true, includeSymbolRelations: true, includeTypeImportEdges: true,
    layers: [], sourceRoots: ["."],
};
const universeOf = (files, globs, excluded) => {
    return [...new Set([
            ...globs.flatMap((glob) => (0, source_globs_1.filesForPattern)(files, glob, excluded)),
            ...(0, source_globs_1.uncapturedForPatterns)(files, globs, excluded),
        ])].sort();
};
/** WGSL provider over the snapshot's complete configured source universe. */
const wgsl = (options) => {
    const globs = options.globs ?? defaultGlobs;
    const excluded = options.excludedDirectories ?? defaultExcludedDirectories;
    const parserKey = options.parserKey ?? options.parser.key;
    return {
        collect(files) {
            const universe = universeOf(files, globs, excluded);
            const sourceModules = [...new Set(globs.flatMap((glob) => (0, source_globs_1.filesForPattern)(files, glob, excluded)))].sort()
                .map((filePath) => ({ filePath, kind: "production" }));
            const context = {
                ...contextFlags, files, session: undefined, rootDirectory: files.root, sourceModules,
            };
            return collectWgslProvider(context, options.parser, universe, options.weslRoot, options.compose ?? []);
        },
        configKey: (0, cache_1.canonicalConfigKey)({
            compose: options.compose ?? [], excludedDirectories: excluded, factsVersion: 7, globs, name: "wgsl", parserKey,
            selectionVersion: source_globs_1.SOURCE_SELECTION_VERSION,
            ...(options.weslRoot === undefined ? {} : { weslRoot: options.weslRoot }),
        }),
        excludedDirectories: excluded,
        name: "wgsl",
        sourceGlobs: globs,
        sources: (files) => universeOf(files, globs, excluded),
    };
};
exports.wgsl = wgsl;
/** The engine registry owns file selection; this collector owns WGSL facts and their normalization. */
const collectWgslProvider = (context, parser, universe, weslRoot, compose = []) => {
    const query = (0, facts_1.createWgslFactsQuery)(parser, weslRoot, compose);
    const catalog = (0, querying_1.collectFactCatalog)(context, [query]);
    return {
        catalog,
        factKeys: [query.key],
        output: (0, normalise_1.normaliseWgsl)(catalog.read(facts_1.wgslFactsKey)[0], universe, { weslRoot }),
    };
};
