"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.typescript = void 0;
/** Purpose: Collect captured TypeScript sources and their extensions as one provider. */
const node_path_1 = __importDefault(require("node:path"));
const ts_morph_1 = require("ts-morph");
const source_globs_1 = require("../core/source-globs");
const querying_1 = require("../querying");
const declaration_evidence_1 = require("../querying/declaration-evidence");
const project_options_1 = require("../querying/project-options");
const source_resolution_1 = require("../querying/source-resolution");
const source_tree_1 = require("../querying/source-tree");
const cache_1 = require("./cache");
const extensions_1 = require("./extensions");
const normalise_source_tree_1 = require("./normalise-source-tree");
const provider_1 = require("./provider");
const sourcePathVisible = (files, excludedPaths) => {
    if (excludedPaths.length === 0)
        return files;
    const hidden = (absolutePath) => {
        const relative = files.relative(absolutePath);
        return relative !== undefined && (0, provider_1.isExcludedPath)(relative, excludedPaths);
    };
    return new Proxy(files, {
        get(target, property) {
            if (property === "text")
                return (file) => (0, provider_1.isExcludedPath)(file, excludedPaths) ? undefined : target.text(file);
            if (property === "provenance") {
                const provenance = target.provenance;
                return { ...provenance, limits: provenance.limits.filter(({ path: file }) => !(0, provider_1.isExcludedPath)(file, excludedPaths)) };
            }
            if (property === "fileExists")
                return (file) => !hidden(file) && target.fileExists(file);
            if (property === "readFile")
                return (file) => hidden(file) ? undefined : target.readFile(file);
            if (property === "listFiles")
                return () => target.listFiles().filter((file) => !(0, provider_1.isExcludedPath)(file, excludedPaths));
            if (property === "directoryExists")
                return (directory) => !hidden(directory) && target.directoryExists(directory);
            if (property === "exists")
                return (entry) => !hidden(entry) && target.exists(entry);
            if (property === "realpath")
                return (entry) => {
                    const real = target.realpath(entry);
                    return hidden(real) ? node_path_1.default.resolve(target.root, entry) : real;
                };
            if (property === "readDirectory")
                return (directory) => {
                    const base = target.relative(directory) ?? "";
                    return target.readDirectory(directory).filter(({ name }) => !(0, provider_1.isExcludedPath)(base === "" ? name : node_path_1.default.posix.join(base, name), excludedPaths));
                };
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
        },
    });
};
const declarationOf = (node) => {
    if (ts_morph_1.ts.isClassDeclaration(node) || ts_morph_1.ts.isClassExpression(node))
        return { declaration: node, kind: "class" };
    if (ts_morph_1.ts.isEnumDeclaration(node))
        return { declaration: node, kind: "enum" };
    if (ts_morph_1.ts.isFunctionDeclaration(node) || ts_morph_1.ts.isFunctionExpression(node))
        return { declaration: node, kind: "function" };
    if (ts_morph_1.ts.isInterfaceDeclaration(node))
        return { declaration: node, kind: "interface" };
    if (ts_morph_1.ts.isModuleDeclaration(node))
        return { declaration: node, kind: "namespace" };
    if (ts_morph_1.ts.isTypeAliasDeclaration(node))
        return { declaration: node, kind: "type" };
    if (ts_morph_1.ts.isMethodDeclaration(node) || ts_morph_1.ts.isMethodSignature(node))
        return { declaration: node, kind: "method" };
    if (ts_morph_1.ts.isConstructorDeclaration(node))
        return { declaration: node, kind: "constructor" };
    if (ts_morph_1.ts.isGetAccessorDeclaration(node) || ts_morph_1.ts.isSetAccessorDeclaration(node) ||
        ts_morph_1.ts.isPropertyDeclaration(node) || ts_morph_1.ts.isPropertySignature(node))
        return { declaration: node, kind: "property" };
    if (ts_morph_1.ts.isVariableDeclaration(node))
        return { declaration: node, kind: "variable" };
    return undefined;
};
const formattedDiagnostics = (files, project, configDiagnostics) => [
    ...configDiagnostics,
    ...project.getProgram().getSyntacticDiagnostics().map((diagnostic) => {
        const raw = diagnostic.compilerObject;
        const file = raw.file === undefined ? undefined : files.relative(raw.file.fileName);
        const line = raw.file === undefined || raw.start === undefined ? undefined
            : raw.file.getLineAndCharacterOfPosition(raw.start).line + 1;
        return `${file ?? "<project>"}${line === undefined ? "" : `:${line}`}: ${ts_morph_1.ts.flattenDiagnosticMessageText(raw.messageText, " ")}`;
    }),
];
/** Review evidence already carries the declaration identities; without it they are collected only for extensions to look up. */
const declarationsOf = (files, project, tree) => tree.typescriptEvidence?.declarations ?? (0, declaration_evidence_1.collectDeclarationAssociations)(tree.modules.map(({ absolutePath }) => project.getSourceFileOrThrow(absolutePath)), (0, source_resolution_1.canonicalPath)(files, files.root)).declarations;
const typeScriptCollection = (files, project, tree, declared) => {
    const declarations = new WeakMap();
    const refs = new Map(declared.map(({ ref }) => [`${ref.file}\0${ref.start}\0${ref.kind}`, ref]));
    const sources = new Map();
    const byPath = new Map();
    for (const source of project.getSourceFiles()) {
        const file = files.relative(source.getFilePath());
        if (file === undefined)
            continue;
        sources.set(file, source.compilerNode);
        byPath.set(source.getFilePath(), source.compilerNode);
        const visit = (node) => {
            const matched = declarationOf(node);
            if (matched !== undefined) {
                const ref = refs.get(`${file}\0${node.getStart(source.compilerNode)}\0${matched.kind}`);
                if (ref !== undefined) {
                    declarations.set(node, ref);
                    const name = ts_morph_1.ts.getNameOfDeclaration(matched.declaration);
                    if (name !== undefined)
                        declarations.set(name, ref);
                }
            }
            ts_morph_1.ts.forEachChild(node, visit);
        };
        visit(source.compilerNode);
    }
    const syntacticDiagnosticFiles = new Set();
    for (const diagnostic of project.getProgram().getSyntacticDiagnostics()) {
        const raw = diagnostic.compilerObject;
        if (raw.file === undefined)
            continue;
        const file = files.relative(raw.file.fileName);
        if (file !== undefined)
            syntacticDiagnosticFiles.add(file);
    }
    return {
        compiler: ts_morph_1.ts,
        tree,
        declarationAt: (node) => typeof node === "object" && node !== null ? declarations.get(node) : undefined,
        relative: (compilerPath) => files.relative(compilerPath),
        pathOf: (source) => files.relative(source.fileName),
        sourceFor: (file) => sources.get(file) ?? byPath.get(node_path_1.default.resolve(files.root, file)),
        positionOf: (node) => {
            const source = node.getSourceFile();
            const file = files.relative(source.fileName) ?? source.fileName;
            const start = node.getStart(source);
            const end = node.getEnd();
            const startPosition = source.getLineAndCharacterOfPosition(start);
            const endPosition = source.getLineAndCharacterOfPosition(end);
            return {
                column: startPosition.character + 1, endColumn: endPosition.character + 1,
                endLine: endPosition.line + 1, end, file, line: startPosition.line + 1, start,
            };
        },
        syntacticDiagnostics: [...syntacticDiagnosticFiles].sort(),
    };
};
const declarationRootsOf = (files, skip) => files.listFiles()
    .filter((filePath) => (0, provider_1.isDeclarationFile)(filePath) && files.text(filePath) !== undefined &&
    !(0, source_globs_1.isExcludedDirectory)(node_path_1.default.posix.dirname(filePath), skip))
    .sort();
const typescript = (options) => {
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
    const configKey = configuredExtensions === undefined ? undefined : (0, cache_1.canonicalConfigKey)({
        excludedDirectories: skip, excludePaths: excludedPaths, extensions: configuredExtensions,
        factsVersion: 6, flags, globs, mode: options.mode, name: "typescript-v2", tsconfig: options.tsconfig,
    });
    return {
        collect(originalFiles) {
            const files = sourcePathVisible(originalFiles, excludedPaths);
            const sourceModules = (0, provider_1.sourcesOf)(files, globs, skip, excludedPaths);
            const supportRequests = (0, extensions_1.supportSourceRequests)(extensions, files);
            let tsconfig = options.tsconfig;
            if (tsconfig === undefined && review) {
                tsconfig = files.text("tsconfig.json") !== undefined
                    ? "tsconfig.json"
                    : files.text("jsconfig.json") !== undefined ? "jsconfig.json" : undefined;
            }
            if (tsconfig === undefined && !review)
                throw new Error("A tsconfig is required outside TypeScript review mode.");
            const configDiagnostics = [];
            const project = (0, querying_1.loadQueryProject)(files, tsconfig, sourceModules, undefined, review, (diagnostics) => {
                configDiagnostics.push(...diagnostics);
            });
            const sourceFailures = (0, querying_1.registerQuerySources)(files, project, supportRequests.map(({ file }) => file));
            if (review) {
                // Declaration files supply ambient types to the program; they never become graph modules (sourceModules excludes them).
                const declarationFailures = (0, querying_1.registerQuerySources)(files, project, declarationRootsOf(files, skip));
                if (declarationFailures.length > 0) {
                    throw new Error(`Captured declaration source unavailable (${declarationFailures[0].file}): ${declarationFailures[0].detail}`);
                }
            }
            const extensionFailures = supportRequests.flatMap((request) => sourceFailures
                .filter(({ file }) => file === request.file)
                .map(({ detail, file }) => ({ detail, extension: request.extension, file })));
            const context = (0, provider_1.contextFor)(files, sourceModules, project, review, flags);
            const collectFull = () => {
                const treeCatalog = (0, querying_1.collectFactCatalog)(context, [querying_1.sourceTreeQuery]);
                const rawTree = treeCatalog.read(querying_1.sourceTreeFactsKey)[0];
                if (rawTree === undefined)
                    throw new Error("TypeScript source-tree query did not produce its captured tree.");
                const diagnostics = review ? formattedDiagnostics(files, project, configDiagnostics) : [];
                const tree = rawTree.typescriptEvidence === undefined || diagnostics.length === 0
                    ? rawTree
                    : {
                        ...rawTree,
                        typescriptEvidence: {
                            ...rawTree.typescriptEvidence,
                            diagnostics: [...new Set([...rawTree.typescriptEvidence.diagnostics, ...diagnostics])],
                        },
                    };
                const extensionContext = extensions.length === 0 ? context : {
                    ...context,
                    typescript: typeScriptCollection(files, project, tree, declarationsOf(files, project, tree)),
                };
                const queries = extensions.map(extensions_1.queryOf);
                if (queries.some(({ key }) => key.id === querying_1.sourceTreeQuery.key.id))
                    throw new Error(`Duplicate fact query key: ${querying_1.sourceTreeQuery.key.id}`);
                const extensionCatalog = (0, querying_1.collectFactCatalog)(extensionContext, queries);
                const catalog = {
                    has: (key) => treeCatalog.has(key) || extensionCatalog.has(key),
                    provenance: treeCatalog.provenance,
                    ...(treeCatalog.uncapturedSources === undefined ? {} : { uncapturedSources: treeCatalog.uncapturedSources }),
                    read: (key) => key.id === querying_1.sourceTreeQuery.key.id
                        ? [tree]
                        : (treeCatalog.has(key) ? treeCatalog.read(key) : extensionCatalog.read(key)),
                };
                const baseOutput = (0, extensions_1.collectExtensions)(extensions, catalog, (0, normalise_source_tree_1.normaliseSourceTree)("typescript", tree), extensionFailures);
                return { tree, catalog, factKeys: [querying_1.sourceTreeQuery.key, ...queries.map(({ key }) => key)], baseOutput };
            };
            const collectImports = () => {
                const tree = (0, source_tree_1.collectImportTree)(context);
                return { tree, catalog: (0, querying_1.collectFactCatalog)(context, []), factKeys: [], baseOutput: (0, normalise_source_tree_1.normaliseSourceTree)("typescript", tree) };
            };
            const { tree, catalog, factKeys, baseOutput } = importsOnly ? collectImports() : collectFull();
            const tsconfigError = review && tsconfig !== undefined ? (0, project_options_1.readCapturedConfig)(files, tsconfig).error : undefined;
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
            for (const file of universe) {
                if ((0, provider_1.isDeclarationFile)(file) && files.text(file) !== undefined) {
                    missingImport(file, "Declaration files supply types only. Their imports were not collected.");
                }
            }
            for (const { filePath, absolutePath } of tree.modules) {
                const source = project.getSourceFileOrThrow(absolutePath).compilerNode;
                for (const ref of [...source.referencedFiles, ...source.typeReferenceDirectives, ...source.libReferenceDirectives]) {
                    missingImport(filePath, `Triple-slash reference '${ref.fileName}' was not followed`, source.getLineAndCharacterOfPosition(ref.pos).line + 1);
                }
                for (const dep of source.amdDependencies)
                    missingImport(filePath, `AMD dependency '${dep.path}' was not followed`);
            }
            return {
                catalog,
                factKeys,
                output: { ...baseOutput, limitFamilies, limits, universe },
            };
        },
        configKey,
        excludedDirectories: skip,
        fatalOnError: review,
        name: "typescript",
        sourceGlobs: globs,
        sources: (files) => (0, provider_1.universeOf)(sourcePathVisible(files, excludedPaths), globs, skip, excludedPaths),
    };
};
exports.typescript = typescript;
