"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.universeOf = exports.sourcesOf = exports.contextFor = exports.contextFlags = exports.isProviderSource = exports.isProviderInput = exports.isExcludedPath = exports.isDeclarationFile = exports.providerGlobs = exports.excluded = void 0;
/** Purpose: Define provider contracts and shared snapshot scope for engine providers. */
const node_path_1 = __importDefault(require("node:path"));
const source_globs_1 = require("../core/source-globs");
const languages_1 = require("../languages");
const project_options_1 = require("../querying/project-options");
Object.defineProperty(exports, "isExcludedPath", { enumerable: true, get: function () { return project_options_1.isExcludedPath; } });
exports.excluded = ["dist", "target"];
exports.providerGlobs = Object.fromEntries(languages_1.LANGUAGE_REGISTRY.map((entry) => [entry.id, entry.sourceGlobs]));
const isDeclarationFile = (filePath) => /\.d\.[cm]?ts$/u.test(filePath);
exports.isDeclarationFile = isDeclarationFile;
const isProviderInput = (name, filePath) => (exports.providerGlobs[name] ?? (0, languages_1.getLanguage)(name)?.sourceGlobs ?? []).some((glob) => (0, source_globs_1.globRegex)(glob).test(filePath)) &&
    !(0, source_globs_1.isExcludedDirectory)(node_path_1.default.posix.dirname(filePath), exports.excluded);
exports.isProviderInput = isProviderInput;
const isProviderSource = (name, filePath) => (0, exports.isProviderInput)(name, filePath) && (name !== "typescript" || !(0, exports.isDeclarationFile)(filePath));
exports.isProviderSource = isProviderSource;
exports.contextFlags = {
    collectCommonJs: true, includeEndPositions: true, includeHeritageKinds: true, includeNestedDeclarations: true,
    includeOutOfScopeEdges: true, includeSymbolRelations: true, includeTypeImportEdges: true,
    layers: [], sourceRoots: ["."],
};
const contextFor = (files, sourceModules, project, includeReviewEvidence = false, flags = exports.contextFlags) => ({
    ...flags, files, includeReviewEvidence, project, rootDirectory: files.root, sourceModules,
});
exports.contextFor = contextFor;
const moduleKind = (filePath) => /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(filePath) ? "test" : "production";
const sourcesOf = (files, globs, skip, excludedPaths = []) => [...new Set(globs.flatMap((glob) => (0, source_globs_1.filesForPattern)(files, glob, skip)))]
    .filter((filePath) => !(0, exports.isDeclarationFile)(filePath) && !(0, project_options_1.isExcludedPath)(filePath, excludedPaths))
    .sort()
    .map((filePath) => ({ filePath, kind: moduleKind(filePath) }));
exports.sourcesOf = sourcesOf;
const universeOf = (files, globs, skip, excludedPaths = []) => {
    const patterns = globs.map(source_globs_1.globRegex);
    const population = new Set([...files.listFiles(), ...files.provenance.limits.map(({ path: filePath }) => filePath)]);
    return [...population].filter((filePath) => patterns.some((pattern) => pattern.test(filePath)) &&
        !(0, project_options_1.isExcludedPath)(filePath, excludedPaths) &&
        !skip.some((directory) => filePath === directory || filePath.startsWith(`${directory}/`)) &&
        !(0, source_globs_1.isExcludedDirectory)(node_path_1.default.posix.dirname(filePath), skip)).sort();
};
exports.universeOf = universeOf;
