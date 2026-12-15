"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.semanticSyntax = exports.semanticFingerprint = exports.printNode = exports.packageSurfaceFactsKey = exports.packageSurfaceExtension = exports.createPackageSurfaceQuery = exports.createValueFlowQuery = exports.sourceTreeQuery = exports.publicModulePaths = exports.isRuntimeModule = exports.consumersOf = exports.styleProvenanceExtension = exports.stylePropertySignature = exports.styleCapabilitySignature = exports.createStyleQuery = exports.parseDiagnostic = exports.diagnosticMessage = exports.diagnosticError = exports.blankQueryIdError = exports.snapshotFileSystemHost = exports.resolveConsumerTarget = exports.declaredPackageNames = exports.canonicalPath = exports.isRepositoryFilePath = exports.RepositoryFileMetrics = exports.createRepositoryTreeQuery = exports.repositoryFiles = exports.createRepositoryFileQuery = exports.registerQuerySources = exports.loadQueryProject = exports.createJsxQuery = exports.createCodebaseModel = exports.CodebaseModel = exports.collectFactCatalog = exports.sourceTreeFactsKey = exports.requireQueryProject = exports.defineFactKey = void 0;
const defineFactKey = (id) => ({ id });
exports.defineFactKey = defineFactKey;
/** Require compiler access in a typed query; tree-only runs deliberately have no Project. */
const requireQueryProject = (context) => {
    if (context.project === undefined)
        throw new Error("Typed fact query requires a configured TypeScript project.");
    return context.project;
};
exports.requireQueryProject = requireQueryProject;
exports.sourceTreeFactsKey = (0, exports.defineFactKey)("source-tree");
const collectFactCatalog = (context, queries) => {
    const ids = new Set();
    const facts = new Map();
    for (const query of queries) {
        if (ids.has(query.key.id))
            throw new Error(`Duplicate fact query key: ${query.key.id}`);
        ids.add(query.key.id);
        facts.set(query.key.id, query.collect(context));
    }
    return {
        has: (key) => facts.has(key.id),
        provenance: context.files.provenance,
        ...(context.uncapturedSources === undefined ? {} : { uncapturedSources: context.uncapturedSources }),
        read: (key) => (facts.get(key.id) ?? []),
    };
};
exports.collectFactCatalog = collectFactCatalog;
var model_1 = require("./model");
Object.defineProperty(exports, "CodebaseModel", { enumerable: true, get: function () { return model_1.CodebaseModel; } });
Object.defineProperty(exports, "createCodebaseModel", { enumerable: true, get: function () { return model_1.createCodebaseModel; } });
var jsx_1 = require("./jsx");
Object.defineProperty(exports, "createJsxQuery", { enumerable: true, get: function () { return jsx_1.createJsxQuery; } });
var project_1 = require("./project");
Object.defineProperty(exports, "loadQueryProject", { enumerable: true, get: function () { return project_1.loadQueryProject; } });
Object.defineProperty(exports, "registerQuerySources", { enumerable: true, get: function () { return project_1.registerQuerySources; } });
var repository_files_1 = require("./repository-files");
Object.defineProperty(exports, "createRepositoryFileQuery", { enumerable: true, get: function () { return repository_files_1.createRepositoryFileQuery; } });
Object.defineProperty(exports, "repositoryFiles", { enumerable: true, get: function () { return repository_files_1.repositoryFiles; } });
var repository_tree_1 = require("./repository-tree");
Object.defineProperty(exports, "createRepositoryTreeQuery", { enumerable: true, get: function () { return repository_tree_1.createRepositoryTreeQuery; } });
var RepositoryFileMetrics_1 = require("./RepositoryFileMetrics");
Object.defineProperty(exports, "RepositoryFileMetrics", { enumerable: true, get: function () { return RepositoryFileMetrics_1.RepositoryFileMetrics; } });
var isRepositoryFilePath_1 = require("./isRepositoryFilePath");
Object.defineProperty(exports, "isRepositoryFilePath", { enumerable: true, get: function () { return isRepositoryFilePath_1.isRepositoryFilePath; } });
var source_resolution_1 = require("./source-resolution");
Object.defineProperty(exports, "canonicalPath", { enumerable: true, get: function () { return source_resolution_1.canonicalPath; } });
Object.defineProperty(exports, "declaredPackageNames", { enumerable: true, get: function () { return source_resolution_1.declaredPackageNames; } });
Object.defineProperty(exports, "resolveConsumerTarget", { enumerable: true, get: function () { return source_resolution_1.resolveConsumerTarget; } });
var snapshot_host_1 = require("./snapshot-host");
Object.defineProperty(exports, "snapshotFileSystemHost", { enumerable: true, get: function () { return snapshot_host_1.snapshotFileSystemHost; } });
var diagnostic_1 = require("./diagnostic");
Object.defineProperty(exports, "blankQueryIdError", { enumerable: true, get: function () { return diagnostic_1.blankQueryIdError; } });
Object.defineProperty(exports, "diagnosticError", { enumerable: true, get: function () { return diagnostic_1.diagnosticError; } });
Object.defineProperty(exports, "diagnosticMessage", { enumerable: true, get: function () { return diagnostic_1.diagnosticMessage; } });
Object.defineProperty(exports, "parseDiagnostic", { enumerable: true, get: function () { return diagnostic_1.parseDiagnostic; } });
var style_query_1 = require("./style-query");
Object.defineProperty(exports, "createStyleQuery", { enumerable: true, get: function () { return style_query_1.createStyleQuery; } });
Object.defineProperty(exports, "styleCapabilitySignature", { enumerable: true, get: function () { return style_query_1.styleCapabilitySignature; } });
Object.defineProperty(exports, "stylePropertySignature", { enumerable: true, get: function () { return style_query_1.stylePropertySignature; } });
Object.defineProperty(exports, "styleProvenanceExtension", { enumerable: true, get: function () { return style_query_1.styleProvenanceExtension; } });
var source_tree_1 = require("./source-tree");
Object.defineProperty(exports, "consumersOf", { enumerable: true, get: function () { return source_tree_1.consumersOf; } });
Object.defineProperty(exports, "isRuntimeModule", { enumerable: true, get: function () { return source_tree_1.isRuntimeModule; } });
Object.defineProperty(exports, "publicModulePaths", { enumerable: true, get: function () { return source_tree_1.publicModulePaths; } });
Object.defineProperty(exports, "sourceTreeQuery", { enumerable: true, get: function () { return source_tree_1.sourceTreeQuery; } });
var value_flow_1 = require("./value-flow");
Object.defineProperty(exports, "createValueFlowQuery", { enumerable: true, get: function () { return value_flow_1.createValueFlowQuery; } });
var package_surface_1 = require("./package-surface");
Object.defineProperty(exports, "createPackageSurfaceQuery", { enumerable: true, get: function () { return package_surface_1.createPackageSurfaceQuery; } });
Object.defineProperty(exports, "packageSurfaceExtension", { enumerable: true, get: function () { return package_surface_1.packageSurfaceExtension; } });
Object.defineProperty(exports, "packageSurfaceFactsKey", { enumerable: true, get: function () { return package_surface_1.packageSurfaceFactsKey; } });
var content_evidence_1 = require("./content-evidence");
Object.defineProperty(exports, "printNode", { enumerable: true, get: function () { return content_evidence_1.printNode; } });
Object.defineProperty(exports, "semanticFingerprint", { enumerable: true, get: function () { return content_evidence_1.semanticFingerprint; } });
Object.defineProperty(exports, "semanticSyntax", { enumerable: true, get: function () { return content_evidence_1.semanticSyntax; } });
