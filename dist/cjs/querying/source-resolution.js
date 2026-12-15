"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.workspaceResolutionHost = exports.resolveConsumerTarget = exports.projectResolutionHost = exports.packageNameOf = exports.declaredPackageNames = exports.createCapturedResolver = exports.canonicalPath = exports.ambiguousWorkspaceTarget = exports.missingPlainSpecifier = exports.isCapturedFile = exports.resolveModuleTarget = exports.resolutionFailure = exports.moduleResolutionHostWithOmissions = exports.moduleResolutionHost = exports.externalPackageName = exports.isBareSpecifier = void 0;
/** Purpose: Resolve canonical module targets without policy verdicts. */
const node_module_1 = require("node:module");
const node_path_1 = __importDefault(require("node:path"));
const ts_morph_1 = require("ts-morph");
const workspace_resolution_1 = require("./workspace-resolution");
Object.defineProperty(exports, "createCapturedResolver", { enumerable: true, get: function () { return workspace_resolution_1.createCapturedResolver; } });
Object.defineProperty(exports, "packageNameOf", { enumerable: true, get: function () { return workspace_resolution_1.packageNameOf; } });
Object.defineProperty(exports, "projectResolutionHost", { enumerable: true, get: function () { return workspace_resolution_1.projectResolutionHost; } });
Object.defineProperty(exports, "workspaceResolutionHost", { enumerable: true, get: function () { return workspace_resolution_1.workspaceResolutionHost; } });
const dependencySections = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
/**
 * Read dependency names from the snapshot root's package.json.
 * Includes dependencies, dev/peer/optional dependencies; an absent manifest yields
 * an empty set. JSON errors propagate; results are not cached.
 */
const declaredPackageNames = (files) => {
    const text = files.readFile(files.absolute("package.json"));
    if (text === undefined)
        return new Set();
    const parsed = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        return new Set();
    const manifest = parsed;
    return new Set(dependencySections.flatMap((section) => {
        const entries = manifest[section];
        return entries !== null && typeof entries === "object" && !Array.isArray(entries)
            ? Object.keys(entries)
            : [];
    }));
};
exports.declaredPackageNames = declaredPackageNames;
const isBareSpecifier = (specifier) => !specifier.startsWith(".") && !specifier.startsWith("/");
exports.isBareSpecifier = isBareSpecifier;
const externalPackageName = (specifier, resolved, root) => {
    if (!(0, exports.isBareSpecifier)(specifier))
        return undefined;
    if (resolved === undefined)
        return (0, workspace_resolution_1.packageNameOf)(specifier);
    const relative = node_path_1.default.relative(root, resolved);
    return resolved.includes(`${node_path_1.default.sep}node_modules${node_path_1.default.sep}`) || relative === ".." || relative.startsWith(`..${node_path_1.default.sep}`)
        ? (0, workspace_resolution_1.packageNameOf)(specifier)
        : undefined;
};
exports.externalPackageName = externalPackageName;
const canonicalPath = (files, value) => files.realpath(node_path_1.default.resolve(value));
exports.canonicalPath = canonicalPath;
const pathMappingMatch = (specifier, pattern) => {
    const wildcard = pattern.indexOf("*");
    if (wildcard < 0)
        return pattern === specifier ? "" : undefined;
    const prefix = pattern.slice(0, wildcard);
    const suffix = pattern.slice(wildcard + 1);
    return specifier.startsWith(prefix) && specifier.endsWith(suffix)
        ? specifier.slice(prefix.length, specifier.length - suffix.length)
        : undefined;
};
const moduleResolutionHost = (files) => (0, workspace_resolution_1.resolutionHostOver)(files, files.root);
exports.moduleResolutionHost = moduleResolutionHost;
const moduleResolutionHostWithOmissions = (files, rootDirectory) => {
    const host = (0, workspace_resolution_1.resolutionHostOver)(files, rootDirectory);
    const omittedFiles = new Set(files.provenance.limits.filter(({ kind }) => kind === "file")
        .map(({ path: filePath }) => node_path_1.default.resolve(files.root, filePath)));
    return {
        ...host,
        fileExists: (filePath) => host.fileExists(filePath) || omittedFiles.has(node_path_1.default.resolve(rootDirectory, filePath)),
    };
};
exports.moduleResolutionHostWithOmissions = moduleResolutionHostWithOmissions;
const resourceTarget = (specifier, importer, compilerOptions, rootDirectory, files) => {
    const pathsBasePath = typeof compilerOptions.pathsBasePath === "string" ? compilerOptions.pathsBasePath : rootDirectory;
    const base = node_path_1.default.resolve(rootDirectory, compilerOptions.baseUrl ?? pathsBasePath);
    const candidates = specifier.startsWith(".")
        ? [node_path_1.default.resolve(node_path_1.default.dirname(importer), specifier)]
        : Object.entries(compilerOptions.paths ?? {}).flatMap(([pattern, targets]) => {
            const match = pathMappingMatch(specifier, pattern);
            return match === undefined
                ? []
                : targets.map((target) => node_path_1.default.resolve(base, target.replace("*", match)));
        });
    return candidates.find((candidate) => files.exists(candidate));
};
const resolutionFailure = (consumer, specifier) => {
    throw new Error(`WHAT: ${consumer} has an unresolved ${specifier === undefined ? "non-literal dynamic import" : `internal import '${specifier}'`}.\n` +
        "WHY: The observed module target must be statically resolvable before consumer relations can be collected; otherwise dependency traversal and cardinality are incomplete.\n" +
        `HOW: ${specifier === undefined
            ? "Remove the dynamic dependency or rehome loading with its owner if it is unnecessary or wrongly owned; if it remains intentional, make the target statically resolvable with literal imports or an explicit registry of literal module loaders."
            : "Remove the import or rehome its responsibility if the dependency is unnecessary or wrongly owned; if it remains intentional, make the specifier resolvable by correcting the specifier, compiler path mapping, or target file."}`);
};
exports.resolutionFailure = resolutionFailure;
/** A null target marks a local or nonliteral resolution failure. Undefined denotes a bare external. */
const resolveModuleTarget = ({ compilerOptions, declaredPackages, files, importer, specifier, rootDirectory = typeof compilerOptions.configFilePath === "string"
    ? node_path_1.default.dirname(compilerOptions.configFilePath)
    : node_path_1.default.dirname(importer.fileName), membership, }, host = (0, exports.moduleResolutionHostWithOmissions)(files, rootDirectory)) => {
    if (specifier === undefined)
        return null;
    const mode = (0, workspace_resolution_1.resolutionModeForUsage)(importer, specifier, compilerOptions, host);
    const literal = (0, workspace_resolution_1.resolveModuleWithWorkspace)(specifier.text, importer.fileName, compilerOptions, host, mode, membership);
    // `?query` and `#fragment` are stripped only when the literal name does not resolve: `./a#x` may be a real file.
    const plainSpecifier = literal === undefined ? (0, workspace_resolution_1.withoutResourceQuery)(specifier.text) : specifier.text;
    const result = plainSpecifier === specifier.text
        ? literal
        : ts_morph_1.ts.resolveModuleName(plainSpecifier, importer.fileName, compilerOptions, host, undefined, undefined, mode).resolvedModule;
    if (result === null)
        return null;
    const resolved = result?.resolvedFileName ?? resourceTarget(plainSpecifier, importer.fileName, compilerOptions, rootDirectory, files);
    if (resolved !== undefined)
        return canonicalPath(files, node_path_1.default.resolve(rootDirectory, resolved));
    const matchingPaths = Object.keys(compilerOptions.paths ?? {}).filter((pattern) => pathMappingMatch(plainSpecifier, pattern) !== undefined);
    const catchAllExternal = matchingPaths.length > 0 && matchingPaths.every((pattern) => pattern === "*") &&
        ((0, node_module_1.isBuiltin)(plainSpecifier) || declaredPackages.has((0, workspace_resolution_1.packageNameOf)(plainSpecifier)));
    return !(0, exports.isBareSpecifier)(plainSpecifier) || plainSpecifier.startsWith("#") || (matchingPaths.length > 0 && !catchAllExternal)
        ? null
        : undefined;
};
exports.resolveModuleTarget = resolveModuleTarget;
/** Resolve a literal from its owning project. Unresolved local and nonliteral targets throw. */
const resolveConsumerTarget = ({ consumer, ...input }) => {
    const target = (0, exports.resolveModuleTarget)(input);
    return target === null ? (0, exports.resolutionFailure)(consumer, input.specifier?.text) : target;
};
exports.resolveConsumerTarget = resolveConsumerTarget;
const captureSuffixes = ["", ".ts", ".tsx", ".js", ".json", "/index.ts", "/index.tsx", "/index.js"];
/** Whether a captured file sits at this path under any suffix the compiler tries. */
const isCapturedFile = (inventory, candidate) => captureSuffixes.some((suffix) => inventory.has(`${candidate}${suffix}`));
exports.isCapturedFile = isCapturedFile;
/** A `?query` or `#fragment` belongs to the specifier, so the literal path wins when it is captured. */
const missingPlainSpecifier = (specifier, importerDirectory, root, isCaptured) => {
    if (specifier.startsWith("#"))
        return specifier;
    const stripped = specifier.split(/[?#]/u)[0] ?? "";
    if (stripped === specifier || !(specifier.startsWith(".") || specifier.startsWith("/")))
        return stripped;
    const literal = specifier.startsWith("/")
        ? node_path_1.default.resolve(root, specifier.slice(1))
        : node_path_1.default.resolve(importerDirectory, specifier);
    return isCaptured(node_path_1.default.relative(root, literal).split(node_path_1.default.sep).join("/")) ? specifier : stripped;
};
exports.missingPlainSpecifier = missingPlainSpecifier;
/** A bare name recorded as ambiguous among workspace members names its member directories as candidates. */
const ambiguousWorkspaceTarget = (specifier, ambiguous) => {
    if (!(0, exports.isBareSpecifier)(specifier))
        return undefined;
    const name = (0, workspace_resolution_1.packageNameOf)(specifier);
    const directories = ambiguous.get(name);
    return directories === undefined
        ? undefined
        : { state: "local-missing", candidates: [...directories].sort(), reason: `ambiguous workspace package ${name}` };
};
exports.ambiguousWorkspaceTarget = ambiguousWorkspaceTarget;
