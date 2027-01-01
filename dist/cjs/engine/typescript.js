"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.withTypeScriptScope = exports.typescript = exports.isScoped = exports.validateScope = void 0;
/** Purpose: Collect captured TypeScript sources and their extensions as one provider. */
const node_path_1 = __importDefault(require("node:path"));
const source_globs_1 = require("../core/source-globs");
const querying_1 = require("../querying");
const ts7_session_1 = require("../querying/ts7-session");
const source_tree_1 = require("../querying/source-tree");
const cache_1 = require("./cache");
const compiler_identity_1 = require("./compiler-identity");
const extensions_1 = require("./extensions");
const normalise_source_tree_1 = require("./normalise-source-tree");
const provider_1 = require("./provider");
const sourcePathVisible = (files, excludedPaths) => {
    if (excludedPaths.length === 0)
        return files;
    const hidden = (absolutePath) => {
        const relative = files.relative(absolutePath);
        if (relative === undefined)
            return false;
        const link = files.snapshot.links[relative];
        return (0, provider_1.isExcludedPath)(relative, excludedPaths) || (link !== undefined && (0, provider_1.isExcludedPath)(link, excludedPaths));
    };
    return new Proxy(files, {
        get(target, property) {
            if (property === "text")
                return (file) => hidden(file) ? undefined : target.text(file);
            if (property === "provenance") {
                const provenance = target.provenance;
                return { ...provenance, limits: provenance.limits.filter(({ path: file }) => !(0, provider_1.isExcludedPath)(file, excludedPaths)) };
            }
            if (property === "fileExists")
                return (file) => !hidden(file) && target.fileExists(file);
            if (property === "readFile")
                return (file) => hidden(file) ? undefined : target.readFile(file);
            if (property === "listFiles")
                return () => target.listFiles().filter((file) => !hidden(file));
            if (property === "directoryExists")
                return (directory) => !hidden(directory) && target.directoryExists(directory);
            if (property === "exists")
                return (entry) => !hidden(entry) && target.exists(entry);
            if (property === "realpath")
                return (entry) => {
                    if (hidden(entry))
                        return node_path_1.default.resolve(target.root, entry);
                    const real = target.realpath(entry);
                    return hidden(real) ? node_path_1.default.resolve(target.root, entry) : real;
                };
            if (property === "readDirectory")
                return (directory) => {
                    if (hidden(directory))
                        return [];
                    const base = target.relative(directory) ?? "";
                    return target.readDirectory(directory).filter(({ name }) => !hidden(base === "" ? name : node_path_1.default.posix.join(base, name)));
                };
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
        },
    });
};
const declarationRootsOf = (files, skip) => files.listFiles()
    .filter((filePath) => (0, provider_1.isDeclarationFile)(filePath) && files.text(filePath) !== undefined &&
    !(0, source_globs_1.isExcludedDirectory)(node_path_1.default.posix.dirname(filePath), skip))
    .sort();
const assertScope = Symbol("assertTypeScriptScope");
/** A cache hit skips collect(), so the input check must run before the cache lookup. */
const validateScope = (provider, files) => provider[assertScope]?.(files);
exports.validateScope = validateScope;
const isScoped = (provider) => assertScope in provider;
exports.isScoped = isScoped;
const configure = (options, scope) => {
    const globs = options.globs ?? provider_1.providerGlobs.typescript;
    const skip = options.excludedDirectories ?? provider_1.excluded;
    const excludedPaths = options.excludePaths ?? [];
    const extensions = options.extensions ?? [];
    const review = options.mode === "review";
    const importsOnly = options.mode === "imports";
    if (importsOnly && (extensions.length || options.includeSymbolRelations)) {
        throw new Error("TypeScript imports mode cannot collect extensions or symbol relations.");
    }
    const flags = { ...provider_1.contextFlags, includeSymbolRelations: options.includeSymbolRelations ?? provider_1.contextFlags.includeSymbolRelations };
    const configuredExtensions = (0, extensions_1.extensionIds)(extensions);
    const identity = (0, compiler_identity_1.compilerIdentity)();
    const configKey = identity === undefined || configuredExtensions === undefined ? undefined : (0, cache_1.canonicalConfigKey)({
        excludedDirectories: skip, excludePaths: excludedPaths, extensions: configuredExtensions,
        compilerIdentity: identity, factsVersion: compiler_identity_1.typescriptFactsVersion, flags, globs, mode: options.mode,
        name: compiler_identity_1.typescriptProviderKey, selectionVersion: source_globs_1.SOURCE_SELECTION_VERSION, tsconfig: options.tsconfig,
        ...(scope && { reportScope: 1, extraRoots: scope.extraRoots }),
    });
    const prepare = (originalFiles) => {
        const files = sourcePathVisible(originalFiles, excludedPaths);
        const sourceModules = (0, provider_1.sourcesOf)(files, globs, skip, excludedPaths);
        const supportRequests = (0, extensions_1.supportSourceRequests)(extensions, files);
        let tsconfig = options.tsconfig;
        if (tsconfig === undefined && review) {
            tsconfig = ["tsconfig.json", "jsconfig.json"].find((file) => files.text(file) !== undefined);
        }
        if (tsconfig === undefined && scope)
            throw new Error("TypeScript report config was not captured.");
        if (tsconfig === undefined && !review)
            throw new Error("A tsconfig is required outside TypeScript review mode.");
        const extra = scope?.extraRoots.filter((file) => {
            const relative = files.relative(file);
            return relative !== undefined && !(0, source_globs_1.isExcludedDirectory)(node_path_1.default.posix.dirname(relative), skip);
        }) ?? [];
        const supportPaths = [...supportRequests.map(({ file }) => file), ...extra];
        const declarationPaths = review ? declarationRootsOf(files, skip) : [];
        return { files, sourceModules, supportRequests, tsconfig, review, importsOnly, supportPaths, declarationPaths, requireValidConfig: !!scope };
    };
    let active = true;
    let ready;
    let failure;
    const check = (files) => {
        if (!scope || !active)
            throw new Error("TypeScript scope is closed.");
        if (scope.files !== files)
            throw new Error("TypeScript scope belongs to a different capture.");
    };
    const ensure = (files) => {
        check(files);
        if (failure)
            throw failure.error;
        if (ready)
            return ready;
        try {
            const input = prepare(files);
            ready = { input, lease: (0, ts7_session_1.acquireQuerySession)(input) };
            return ready;
        }
        catch (error) {
            failure = { error };
            throw error;
        }
    };
    const provider = {
        ...(scope && { [assertScope]: check }),
        collect(originalFiles) {
            const bound = scope && ensure(originalFiles);
            const input = bound?.input ?? prepare(originalFiles);
            const { files, sourceModules, supportRequests, tsconfig } = input;
            const collect = (session) => {
                const host = (0, ts7_session_1.hostForSession)(session);
                const context = (0, provider_1.contextFor)(files, sourceModules, session, review, flags);
                const collectFull = () => {
                    const treeCatalog = (0, querying_1.collectFactCatalog)(context, [querying_1.sourceTreeQuery]);
                    const tree = treeCatalog.read(querying_1.sourceTreeFactsKey)[0];
                    if (!tree)
                        throw new Error("TypeScript source-tree query did not produce its captured tree.");
                    const queries = extensions.map(extensions_1.queryOf);
                    if (queries.some(({ key }) => key.id === querying_1.sourceTreeQuery.key.id))
                        throw new Error(`Duplicate fact query key: ${querying_1.sourceTreeQuery.key.id}`);
                    const collection = !queries.length ? undefined : {
                        session, tree, sourceFor: session.sourceFor, pathOf: session.pathOf, relative: session.relative,
                        positionOf: session.positionOf, declarationAt: session.declarationAt, syntacticDiagnostics: session.syntacticDiagnostics,
                    };
                    const extensionCatalog = (0, querying_1.collectFactCatalog)({ ...context, typescript: collection }, queries);
                    const catalog = {
                        ...treeCatalog,
                        has: (key) => treeCatalog.has(key) || extensionCatalog.has(key),
                        read: (key) => treeCatalog.has(key) ? treeCatalog.read(key) : extensionCatalog.read(key),
                    };
                    const extensionFailures = supportRequests.flatMap((request) => host.supportFailures
                        .filter(({ file }) => file === request.file)
                        .map(({ detail, file }) => ({ detail, extension: request.extension, file })));
                    const baseOutput = (0, extensions_1.collectExtensions)(extensions, catalog, (0, normalise_source_tree_1.normaliseSourceTree)("typescript", tree), extensionFailures);
                    return { tree, catalog, factKeys: [querying_1.sourceTreeQuery.key, ...queries.map(({ key }) => key)], baseOutput };
                };
                const collectImports = () => {
                    const tree = (0, source_tree_1.collectImportTree)(context);
                    return { tree, catalog: (0, querying_1.collectFactCatalog)(context, []), factKeys: [], baseOutput: (0, normalise_source_tree_1.normaliseSourceTree)("typescript", tree) };
                };
                const { tree, catalog, factKeys, baseOutput } = importsOnly ? collectImports() : collectFull();
                const tsconfigError = review ? host.configError : undefined;
                const limitFamilies = new Map(baseOutput.limitFamilies);
                const limits = [...baseOutput.limits];
                if (tsconfigError !== undefined && tsconfig !== undefined) {
                    const limit = {
                        detail: `Invalid TypeScript config (${tsconfig}): ${tsconfigError}`,
                        kind: "parse-error", location: { file: tsconfig }, provider: "typescript",
                    };
                    limitFamilies.set(limit, [...baseOutput.collected]);
                    limits.push(limit);
                }
                const universe = (0, provider_1.universeOf)(files, globs, skip, excludedPaths);
                const missingImport = (file, detail, line) => {
                    const limit = {
                        detail, kind: "not-collected", location: { file, ...(line === undefined ? {} : { line }) },
                        provider: "typescript", relation: "imports",
                    };
                    limitFamilies.set(limit, ["imports", "site:import"]);
                    limits.push(limit);
                };
                for (const { file, detail } of host.resolutionLimitsFor(tree.externalImports))
                    missingImport(file, detail);
                for (const file of universe) {
                    if ((0, provider_1.isDeclarationFile)(file) && files.text(file) !== undefined) {
                        missingImport(file, "Declaration files supply types only. Their imports were not collected.");
                    }
                }
                for (const { filePath } of tree.modules) {
                    const source = host.syntaxFor(filePath);
                    if (source === undefined)
                        throw new Error(`Checked source is not loaded: ${filePath}`);
                    for (const ref of [...source.referencedFiles, ...source.typeReferenceDirectives, ...source.libReferenceDirectives]) {
                        missingImport(filePath, `Triple-slash reference '${ref.fileName}' was not followed`, source.getLineAndCharacterOfPosition(ref.pos).line + 1);
                    }
                    const leading = source.text.slice(0, source.statements[0]?.getStart(source) ?? source.end);
                    for (const match of leading.matchAll(/^\s*\/\/\/\s*<amd-dependency\b[^>]*\bpath=["']([^"']+)["']/gmu)) {
                        missingImport(filePath, `AMD dependency '${match[1]}' was not followed`);
                    }
                }
                return {
                    catalog,
                    factKeys,
                    output: { ...baseOutput, limitFamilies, limits, universe },
                };
            };
            if (bound)
                return collect(bound.lease.session);
            return (0, ts7_session_1.withQuerySession)(input, collect);
        },
        configKey,
        excludedDirectories: skip,
        fatalOnError: review && !scope,
        name: "typescript",
        sourceGlobs: globs,
        sources(files) {
            if (scope)
                check(files);
            return (0, provider_1.universeOf)(sourcePathVisible(files, excludedPaths), globs, skip, excludedPaths);
        },
    };
    return {
        provider,
        query: () => ensure(scope.files).lease.session,
        close() {
            active = false;
            const lease = ready?.lease;
            ready = undefined;
            lease?.close();
        },
    };
};
const typescript = (options) => configure(options).provider;
exports.typescript = typescript;
const withTypeScriptScope = (files, options, run) => {
    const { extraRoots = [], ...settings } = options;
    const { provider, query, close } = configure({ ...settings, mode: "review" }, { files, extraRoots: [...new Set(extraRoots)].sort() });
    try {
        const result = run({ provider, query });
        if (typeof result?.then === "function") {
            throw new Error("TypeScript scopes require a synchronous callback.");
        }
        return result;
    }
    finally {
        close();
    }
};
exports.withTypeScriptScope = withTypeScriptScope;
