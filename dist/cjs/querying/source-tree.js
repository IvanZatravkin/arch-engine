"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.consumersOf = exports.publicModulePaths = exports.sourceTreeQuery = exports.collectSourceTree = exports.collectDirectories = exports.collectImportTree = exports.sourceModuleFact = exports.isRuntimeModule = void 0;
/** Purpose: Collect the canonical source tree and compose its semantic queries. */
const node_path_1 = __importDefault(require("node:path"));
const declarations_1 = require("./declarations");
const module_observations_1 = require("./module-observations");
const review_evidence_1 = require("./review-evidence");
const source_module_ast_1 = require("./source-module-ast");
const source_resolution_1 = require("./source-resolution");
const call_literals_1 = require("./call-literals");
const symbol_relations_1 = require("./symbol-relations");
const index_1 = require("./index");
const isRuntimeModule = (kind) => kind === "generated" || kind === "production";
exports.isRuntimeModule = isRuntimeModule;
const layerOf = (absolutePath, layers) => layers
    .filter(({ root }) => absolutePath === root || absolutePath.startsWith(`${root}${node_path_1.default.sep}`))
    .sort((left, right) => right.root.length - left.root.length)[0];
/** Builds the module fact every source-tree provider emits: the input plus its canonical path, owning layer and AST facts. */
const sourceModuleFact = (context, input, absolutePath, ast, extras) => {
    const layer = layerOf(absolutePath, context.layers);
    return {
        ...input,
        ...extras,
        absolutePath,
        ast,
        layer: layer?.name,
        layerRoot: layer?.root,
        layerRootPath: layer === undefined
            ? undefined
            : node_path_1.default.relative(context.rootDirectory, layer.root).split(node_path_1.default.sep).join(node_path_1.default.posix.sep),
    };
};
exports.sourceModuleFact = sourceModuleFact;
const collectModules = (context, collect) => {
    const project = (0, index_1.requireQueryProject)(context);
    const sourceFiles = new Map();
    const modules = context.sourceModules.map((input) => {
        const absolutePath = (0, source_resolution_1.canonicalPath)(context.files, node_path_1.default.join(context.rootDirectory, input.filePath));
        const sourceFile = project.getSourceFile(absolutePath);
        if (sourceFile === undefined)
            throw new Error(`Checked source is not loaded: ${input.filePath}`);
        sourceFiles.set(absolutePath, sourceFile);
        return collect(input, absolutePath, sourceFile);
    });
    return {
        modules: modules.sort((left, right) => left.filePath.localeCompare(right.filePath)),
        sourceFiles,
    };
};
/** The import graph needs registered sources but no declaration or export analysis. */
const collectImportTree = (context) => {
    const { modules, sourceFiles } = collectModules(context, (input, absolutePath) => ({ ...input, absolutePath }));
    const { consumers, externalImports, inputErrors, unresolvedImports } = (0, module_observations_1.collectModuleObservations)(context, modules, sourceFiles);
    return { modules, consumers, externalImports, inputErrors, unresolvedImports };
};
exports.collectImportTree = collectImportTree;
/** Derives the directory facts from module facts; shared by every source-tree provider. */
const collectDirectories = (context, modules) => {
    const directModules = new Map();
    const childDirectories = new Map();
    const directoryRoles = new Map();
    for (const module of modules) {
        const directory = node_path_1.default.posix.dirname(module.filePath);
        directModules.set(directory, [...(directModules.get(directory) ?? []), module]);
        const sourceRoot = context.sourceRoots
            .filter((root) => root === "." || module.filePath === root || module.filePath.startsWith(`${root}/`))
            .sort((left, right) => right.length - left.length).at(0);
        if (sourceRoot === undefined)
            throw new Error(`Checked source has no source root: ${module.filePath}`);
        let child = directory;
        directoryRoles.set(directory, (directoryRoles.get(directory) ?? new Set()).add(module.kind));
        while (child !== sourceRoot) {
            const parent = node_path_1.default.posix.dirname(child);
            const children = childDirectories.get(parent) ?? new Set();
            children.add(child);
            childDirectories.set(parent, children);
            directoryRoles.set(parent, (directoryRoles.get(parent) ?? new Set()).add(module.kind));
            child = parent;
        }
    }
    const directories = new Set([...directModules.keys(), ...childDirectories.keys()]);
    return [...directories].map((directoryPath) => {
        const modulesInDirectory = directModules.get(directoryPath) ?? [];
        const children = [...(childDirectories.get(directoryPath) ?? [])].sort();
        return {
            childDirectories: children,
            directChildren: [...children, ...modulesInDirectory.map(({ filePath }) => filePath)].sort(),
            directModules: modulesInDirectory,
            directoryPath,
            roles: [...(directoryRoles.get(directoryPath) ?? [])].sort(),
            runtimeChildDirectories: children.filter((child) => [...(directoryRoles.get(child) ?? [])].some(exports.isRuntimeModule)),
            sourceRoot: context.sourceRoots.includes(directoryPath),
        };
    }).sort((left, right) => left.directoryPath.localeCompare(right.directoryPath));
};
exports.collectDirectories = collectDirectories;
const wantsReviewEvidence = (context) => context.includeReviewEvidence ??
    (context.includeSymbolRelations === true &&
        context.includeEndPositions === true &&
        context.includeTypeImportEdges === true);
/** Collects canonical module, declaration, edge, and optional review facts from a query context. */
const collectSourceTree = (context) => {
    const relationOwners = context.includeSymbolRelations ? new Map() : undefined;
    const { modules, sourceFiles } = collectModules(context, (input, absolutePath, source) => (0, exports.sourceModuleFact)(context, input, absolutePath, (0, source_module_ast_1.sourceModuleAst)(source, input.filePath, context, relationOwners)));
    const semantic = (0, declarations_1.collectClasses)(context, modules, sourceFiles);
    const reviewTree = wantsReviewEvidence(context) ? (0, review_evidence_1.collectReviewTree)(context, modules, sourceFiles) : undefined;
    const moduleFacts = reviewTree ?? (0, module_observations_1.collectModuleObservations)(context, modules, sourceFiles);
    return {
        classes: semantic.classes,
        consumers: moduleFacts.consumers,
        declarations: modules.flatMap(({ ast }) => ast.declarations),
        directories: (0, exports.collectDirectories)(context, modules),
        exports: (0, declarations_1.collectExports)(context, modules, sourceFiles),
        ...(moduleFacts.externalImports.length === 0 ? {} : { externalImports: moduleFacts.externalImports }),
        inheritance: semantic.inheritance,
        ...(moduleFacts.inputErrors.length === 0 ? {} : { inputErrors: moduleFacts.inputErrors }),
        modules,
        objectMaps: (0, declarations_1.collectObjectMaps)(context, modules, sourceFiles),
        ...(reviewTree !== undefined ? { typescriptEvidence: reviewTree.typescriptEvidence } : {}),
        ...(relationOwners !== undefined
            ? {
                symbolRelations: (0, symbol_relations_1.collectSymbolRelations)(sourceFiles.values(), (0, source_resolution_1.canonicalPath)(context.files, context.rootDirectory), relationOwners, context.includeEndPositions),
                callLiterals: (0, call_literals_1.collectCallLiterals)(sourceFiles.values(), (0, source_resolution_1.canonicalPath)(context.files, context.rootDirectory), relationOwners, context.includeEndPositions),
            }
            : {}),
        unresolvedImports: moduleFacts.unresolvedImports,
    };
};
exports.collectSourceTree = collectSourceTree;
exports.sourceTreeQuery = {
    collect: (context) => [(0, exports.collectSourceTree)(context)],
    key: { id: "source-tree" },
};
const publicModulePaths = (tree) => {
    const exposed = new Set(tree.modules
        .filter(({ absolutePath, filePath, layerRoot }) => layerRoot !== undefined &&
        node_path_1.default.dirname(absolutePath) === layerRoot &&
        /^index\.[cm]?[jt]sx?$/u.test(node_path_1.default.posix.basename(filePath)))
        .map(({ filePath }) => filePath));
    for (let changed = true; changed;) {
        changed = false;
        for (const edge of tree.consumers) {
            if (edge.kind !== "re-export" || edge.outOfScope || !exposed.has(edge.consumer) || exposed.has(edge.target))
                continue;
            exposed.add(edge.target);
            changed = true;
        }
    }
    return exposed;
};
exports.publicModulePaths = publicModulePaths;
const consumersOf = (tree, target) => [
    ...new Set(tree.consumers.filter((edge) => edge.target === target).map(({ consumer }) => consumer)),
];
exports.consumersOf = consumersOf;
