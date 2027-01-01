"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.runArchitecture = exports.collectArchitectureFacts = void 0;
/** Purpose: Collect generic facts over an optional typed session and run supplied rules. */
const node_path_1 = __importDefault(require("node:path"));
const querying_1 = require("../querying");
const ts7_session_1 = require("../querying/ts7-session");
const snapshot_1 = require("../snapshot");
const source_globs_1 = require("./source-globs");
/** Any query keyed `source-tree` (the TypeScript singleton or another provider) selects source files from the globs. */
const discoversSources = (config) => config.queries.some(({ key }) => key.id === querying_1.sourceTreeFactsKey.id);
const PNPM_WORKSPACE_PATH = "pnpm-workspace.yaml";
const validateConfig = (config) => {
    if (config.queries.length === 0)
        throw new Error("Architecture config must declare queries.");
    if (config.rules.length === 0)
        throw new Error("Architecture config must declare rules.");
    if (!discoversSources(config))
        return;
    if (config.queries.includes(querying_1.sourceTreeQuery) && (config.tsConfigFilePath === undefined || config.tsConfigFilePath.trim().length === 0)) {
        throw new Error("Typed architecture config must declare a non-empty tsconfig path.");
    }
    if (config.sourceGlobs.length === 0 || config.sourceGlobs.some((glob) => glob.trim().length === 0)) {
        throw new Error("Architecture config must declare non-empty source globs.");
    }
    if (config.sourceRoots.length === 0 || config.sourceRoots.some((root) => root.trim().length === 0)) {
        throw new Error("Architecture config must declare non-empty source roots.");
    }
    const names = config.layers.map(({ name }) => name);
    if (names.some((name) => name.trim().length === 0) || new Set(names).size !== names.length) {
        throw new Error("Architecture layer names must be unique and non-empty.");
    }
    if (config.layers.some(({ path: layerPath }) => layerPath.trim().length === 0)) {
        throw new Error("Architecture layer paths must be non-empty.");
    }
};
const sourceModulesFor = (files, config) => {
    const selected = new Set();
    for (const pattern of config.sourceGlobs) {
        for (const filePath of (0, source_globs_1.filesForPattern)(files, pattern, config.excludedDirectories ?? []))
            selected.add(filePath);
    }
    if (selected.size === 0)
        throw new Error("Architecture config matched no source files.");
    return [...selected].sort().map((filePath) => ({ filePath, kind: config.moduleKind(filePath) }));
};
/** The snapshot a run reads: one already taken, or a read-only capture of a directory holding what the config needs. */
const filesFor = (input, config) => {
    if (input instanceof snapshot_1.SnapshotFileSystem)
        return input;
    const dependencies = config.dependencyTypes === "installed" ? (0, snapshot_1.installedDependencyTypes)() : undefined;
    if (typeof input !== "string")
        return new snapshot_1.SnapshotFileSystem(input, dependencies);
    const sources = config.sourceGlobs.map(source_globs_1.globRegex);
    const excluded = config.excludedDirectories ?? [];
    // Source-tree resolution reads pnpm-workspace.yaml for workspace membership; defaultCapture only selects TS/JS/JSON.
    const needsWorkspaceManifest = config.queries.includes(querying_1.sourceTreeQuery);
    // A glob such as `**/*.ts` also matches excluded directories; those are never sources, so they must not take the first budget.
    const required = (filePath) => (needsWorkspaceManifest && filePath === PNPM_WORKSPACE_PATH) ||
        (sources.some((source) => source.test(filePath)) &&
            !(0, source_globs_1.isExcludedDirectory)(node_path_1.default.posix.dirname(filePath), excluded));
    const inScope = (filePath) => !(0, source_globs_1.isExcludedDirectory)(node_path_1.default.posix.dirname(filePath), excluded);
    const queried = (filePath) => inScope(filePath) && config.queries.some((query) => query.captures?.(filePath) === true);
    return new snapshot_1.SnapshotFileSystem((0, snapshot_1.captureDirectory)(input, node_path_1.default.basename(node_path_1.default.resolve(input)), {
        ...config.captureLimits, capture: snapshot_1.defaultCapture, queried, required,
    }), dependencies);
};
const collectArchitectureFacts = (input, config) => {
    validateConfig(config);
    const files = filesFor(input, config);
    const rootDirectory = files.root;
    const typed = config.queries.includes(querying_1.sourceTreeQuery);
    const sourceModules = discoversSources(config) ? sourceModulesFor(files, config) : [];
    const context = {
        collectCommonJs: config.collectCommonJs,
        files,
        includeDeclarationSignatures: config.includeDeclarationSignatures,
        includeEndPositions: config.includeEndPositions,
        includeHeritageKinds: config.includeHeritageKinds,
        includeNestedDeclarations: config.includeNestedDeclarations,
        includeOutOfScopeEdges: config.includeOutOfScopeEdges,
        includeResourceEdges: config.includeResourceEdges,
        includeSymbolRelations: config.includeSymbolRelations,
        includeTypeImportEdges: config.includeTypeImportEdges,
        layers: config.layers.map(({ name, path: layerPath }) => ({
            name,
            root: node_path_1.default.resolve(rootDirectory, layerPath),
        })),
        rootDirectory,
        sourceModules,
        sourceRoots: config.sourceRoots,
        strict: config.compat?.strict,
        uncapturedSources: discoversSources(config)
            ? (0, source_globs_1.uncapturedForPatterns)(files, config.sourceGlobs, config.excludedDirectories ?? [])
            : [],
    };
    const collect = (input) => (0, querying_1.createCodebaseModel)((0, querying_1.collectFactCatalog)(input, config.queries));
    const model = typed ? (0, ts7_session_1.withQuerySession)({
        files, sourceModules, tsconfig: config.tsConfigFilePath, compilerOptions: config.compilerOptions,
        review: false, supportPaths: [], declarationPaths: [],
    }, (session) => collect({ ...context, session })) : collect(context);
    if (config.compat?.strict) {
        const excluded = config.excludedDirectories ?? [];
        const inScope = (filePath) => !(0, source_globs_1.isExcludedDirectory)(node_path_1.default.posix.dirname(filePath), excluded);
        const sourcePaths = discoversSources(config) ? (0, source_globs_1.uncapturedForPatterns)(files, config.sourceGlobs, excluded) : [];
        const resolutionPaths = config.queries.includes(querying_1.sourceTreeQuery)
            ? model.facts.read(querying_1.sourceTreeFactsKey).flatMap((facts) => facts.unresolvedImports ?? [])
                .flatMap(({ targetFile }) => targetFile === undefined ? [] : [targetFile])
            : [];
        const queryPaths = files.provenance.limits.flatMap(({ path: filePath }) => config.queries.some((query) => query.captures?.(filePath) === true) ? [filePath] : []);
        const workspaceManifestPaths = typed ? [PNPM_WORKSPACE_PATH] : [];
        const scopedPaths = new Set([...sourcePaths, ...resolutionPaths.filter(inScope), ...workspaceManifestPaths, ...queryPaths.filter(inScope)]);
        const strictLimit = files.provenance.limits.find(({ kind, path: filePath }) => kind !== "directory" && scopedPaths.has(filePath));
        if (strictLimit !== undefined)
            throw new Error(`Snapshot limit (${strictLimit.reason}): ${strictLimit.path}`);
    }
    return model;
};
exports.collectArchitectureFacts = collectArchitectureFacts;
const runArchitecture = (input, config) => {
    const model = collectArchitectureFacts(input, config);
    return config.rules
        .flatMap((rule) => rule(model))
        .sort((left, right) => `${left.source.filePath}:${left.source.line ?? 0}:${left.ruleId}`.localeCompare(`${right.source.filePath}:${right.source.line ?? 0}:${right.ruleId}`));
};
exports.runArchitecture = runArchitecture;
