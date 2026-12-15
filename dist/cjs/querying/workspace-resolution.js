"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.workspaceResolutionHost = exports.createCapturedResolver = exports.resolutionModeForUsage = exports.resolveModuleWithWorkspace = exports.resolveWorkspacePackage = exports.projectResolutionHost = exports.resolutionHostOver = exports.packageNameOf = exports.withoutResourceQuery = void 0;
/** Purpose: Unify captured compiler and site resolution with workspace packages and alignment limits. */
const node_path_1 = __importDefault(require("node:path"));
const ts_morph_1 = require("ts-morph");
const workspace_resolution_entries_1 = require("./workspace-resolution-entries");
const optionsCacheByHost = new WeakMap();
const hasOwn = (record, key) => Object.prototype.hasOwnProperty.call(record, key);
const withoutResourceQuery = (specifier) => specifier.startsWith("#") ? specifier : specifier.split(/[?#]/u)[0] ?? "";
exports.withoutResourceQuery = withoutResourceQuery;
const packageNameOf = (specifier) => {
    const segments = specifier.split(/[/?#]/u);
    return specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0] ?? "";
};
exports.packageNameOf = packageNameOf;
/** Resolution host over any file system exposing the same reads; shared by snapshots and loaded Projects. */
const resolutionHostOver = (system, rootDirectory) => {
    const abs = (filePath) => node_path_1.default.resolve(rootDirectory, filePath);
    return {
        directoryExists: (p) => system.directoryExists(abs(p)), fileExists: (p) => system.fileExists(abs(p)),
        getCurrentDirectory: () => rootDirectory, readFile: (p) => system.readFile(abs(p))?.replace(/^\uFEFF/u, ""), realpath: (p) => system.realpath(abs(p)),
    };
};
exports.resolutionHostOver = resolutionHostOver;
/** The host a loaded Project reads through; replaces `ts.sys` for compiler queries about package manifests. */
const projectResolutionHost = (project) => {
    const system = project.getFileSystem();
    return (0, exports.resolutionHostOver)({
        directoryExists: (p) => system.directoryExistsSync(p), fileExists: (p) => system.fileExistsSync(p),
        readFile: (p) => system.fileExistsSync(p) ? system.readFileSync(p) : undefined, realpath: (p) => system.realpathSync(p),
    }, system.getCurrentDirectory());
};
exports.projectResolutionHost = projectResolutionHost;
const withOmittedFiles = (host, root, omitted) => {
    const hidden = new Set(omitted.filter(({ kind }) => kind === "file").map(({ path: p }) => node_path_1.default.resolve(root, p)));
    return hidden.size === 0 ? host : { ...host, fileExists: (p) => host.fileExists(p) || hidden.has(node_path_1.default.resolve(root, p)) };
};
const toRelativeFile = (root, filePath) => {
    const normalized = filePath.replace(/\\/gu, "/");
    if (!node_path_1.default.isAbsolute(filePath))
        return node_path_1.default.posix.normalize(normalized).replace(/^\.\//u, "");
    const relative = node_path_1.default.relative(root, node_path_1.default.resolve(root, filePath)).split(node_path_1.default.sep).join("/");
    return relative === ".." || relative.startsWith("../") || node_path_1.default.isAbsolute(relative) ? normalized : relative;
};
const isReadonlyMap = (value) => value instanceof Map;
const memberDirectoryOf = (membership, name) => {
    if (membership === undefined)
        return undefined;
    const single = (entry) => entry === undefined ? undefined : typeof entry === "string" ? (entry.length > 0 ? entry : null) : (entry.length === 1 && entry[0].length > 0 ? entry[0] : null);
    if (!("members" in membership))
        return single(membership.get(name));
    const { ambiguous, members } = membership;
    const dup = ambiguous !== undefined && (ambiguous instanceof Set || ambiguous instanceof Map ? ambiguous.has(name) : Array.isArray(ambiguous) ? ambiguous.includes(name) : hasOwn(ambiguous, name));
    return dup ? null : single(isReadonlyMap(members) ? members.get(name) : hasOwn(members, name) ? members[name] : undefined);
};
const packageOptions = (packageRoot, callerOptions, host) => {
    const configPath = ["tsconfig.json", "jsconfig.json"].map((name) => node_path_1.default.join(packageRoot, name)).find((file) => host.fileExists(file));
    if (configPath === undefined)
        return callerOptions;
    let cache = optionsCacheByHost.get(host);
    if (cache === undefined) {
        cache = new Map();
        optionsCacheByHost.set(host, cache);
    }
    if (!cache.has(configPath)) {
        const config = ts_morph_1.ts.readConfigFile(configPath, (file) => host.readFile(file));
        if (config.error !== undefined || config.config === undefined)
            cache.set(configPath, null);
        else {
            const parseHost = {
                directoryExists: host.directoryExists ? (dir) => host.directoryExists(dir) : () => false,
                fileExists: (file) => host.fileExists(file), getCurrentDirectory: () => host.getCurrentDirectory?.() ?? packageRoot,
                readDirectory: () => [], readFile: (file) => host.readFile(file), useCaseSensitiveFileNames: true,
            };
            const parsed = ts_morph_1.ts.parseJsonConfigFileContent(config.config, parseHost, packageRoot, {}, configPath);
            cache.set(configPath, parsed.errors.every(({ code }) => code === 18003) ? parsed.options : null);
        }
    }
    const parsed = cache.get(configPath);
    return parsed === null || parsed === undefined ? undefined : {
        ...callerOptions, configFilePath: parsed.configFilePath, outDir: parsed.outDir, rootDir: parsed.rootDir,
        declarationDir: parsed.declarationDir ?? callerOptions.declarationDir, moduleResolution: callerOptions.moduleResolution ?? parsed.moduleResolution,
    };
};
const readPackageManifest = (packageRoot, host) => {
    const manifestPath = node_path_1.default.join(packageRoot, "package.json");
    const text = host.fileExists(manifestPath) ? host.readFile(manifestPath) : undefined;
    if (text === undefined)
        return undefined;
    try {
        const parsed = JSON.parse(text);
        return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : undefined;
    }
    catch {
        return null;
    }
};
const isWithinDirectory = (directory, file) => {
    const relative = node_path_1.default.relative(directory, file);
    return relative !== "" && relative !== ".." && !relative.startsWith(`..${node_path_1.default.sep}`) && !node_path_1.default.isAbsolute(relative);
};
/** A manifest entry under outDir or declarationDir names compiled output; its captured source sits under rootDir. */
const sourceEntryCandidates = (packageRoot, entry, options) => {
    const { declarationDir, outDir, rootDir } = options;
    const target = node_path_1.default.resolve(packageRoot, entry);
    const outputDir = [outDir, declarationDir].find((dir) => dir !== undefined && isWithinDirectory(dir, target));
    if (rootDir === undefined || outputDir === undefined)
        return [entry];
    const source = node_path_1.default.join(rootDir, node_path_1.default.relative(outputDir, target));
    return [`./${node_path_1.default.relative(packageRoot, source).split(node_path_1.default.sep).join("/")}`, entry];
};
/** Resolve a package only when captured workspace metadata identifies one unambiguous member. */
const resolveWorkspacePackage = (specifier, callerOptions, host, mode, membership) => {
    if (/^[.#/]/u.test(specifier) || specifier.includes("?") || (specifier.startsWith("@") && !specifier.includes("/")))
        return undefined;
    const packageName = (0, exports.packageNameOf)(specifier);
    const memberDirectory = memberDirectoryOf(membership, packageName);
    if (memberDirectory === undefined || memberDirectory === null)
        return memberDirectory;
    const packageRoot = node_path_1.default.resolve(host.getCurrentDirectory?.() ?? "/", memberDirectory);
    const options = packageOptions(packageRoot, callerOptions, host);
    if (options === undefined)
        return null;
    const virtualFile = node_path_1.default.join(packageRoot, "__workspace_resolution__.ts");
    const resolveAtPackage = (target) => ts_morph_1.ts.resolveModuleName(target, virtualFile, options, host, undefined, undefined, mode).resolvedModule;
    const resolved = resolveAtPackage(specifier);
    if (resolved !== undefined)
        return resolved;
    const manifest = readPackageManifest(packageRoot, host);
    if (manifest === null || manifest?.exports !== undefined)
        return null;
    const entries = [manifest?.types, manifest?.typings, manifest?.module, manifest?.main]
        .filter((entry) => typeof entry === "string" && entry.length > 0)
        .map((entry) => (entry.startsWith(".") ? entry : `./${entry}`));
    const candidates = specifier === packageName
        ? [...entries.flatMap((entry) => sourceEntryCandidates(packageRoot, entry, options)), "./index"]
        : [`./${specifier.slice(packageName.length + 1)}`];
    return candidates.map(resolveAtPackage).find((hit) => hit !== undefined) ?? null;
};
exports.resolveWorkspacePackage = resolveWorkspacePackage;
/** The same compiler-first decision is shared by checker binding and syntax observations. */
const resolveModuleWithWorkspace = (specifier, importer, options, host, mode, membership, redirectedReference) => {
    const resolve = (opts) => ts_morph_1.ts.resolveModuleName(specifier, importer, opts, host, undefined, redirectedReference, mode).resolvedModule;
    const direct = resolve(options);
    if (direct !== undefined)
        return direct;
    if (specifier.startsWith("#")) {
        const manifest = ts_morph_1.ts.findConfigFile(node_path_1.default.dirname(importer), (file) => host.fileExists(file), "package.json");
        const scoped = manifest === undefined ? undefined : packageOptions(node_path_1.default.dirname(manifest), options, host);
        return scoped === undefined ? undefined : resolve(scoped);
    }
    return (0, exports.resolveWorkspacePackage)(specifier, options, host, mode, membership);
};
exports.resolveModuleWithWorkspace = resolveModuleWithWorkspace;
const resolveWithPolicy = (specifier, importer, options, host, mode, membership, redirectedReference) => {
    const literal = (0, exports.resolveModuleWithWorkspace)(specifier, importer, options, host, mode, membership, redirectedReference);
    const plain = (0, exports.withoutResourceQuery)(specifier);
    return literal === undefined && plain !== specifier
        ? ts_morph_1.ts.resolveModuleName(plain, importer, options, host, undefined, redirectedReference, mode).resolvedModule
        : literal;
};
/** Use the importing file's implied format when ts-morph's standalone source lacks it. */
const resolutionModeForUsage = (importer, usage, options, host) => (usage.parent !== undefined ? ts_morph_1.ts.getModeForUsageLocation(importer, usage, options) : undefined) ??
    ts_morph_1.ts.getImpliedNodeFormatForFile(importer.fileName, undefined, host, options);
exports.resolutionModeForUsage = resolutionModeForUsage;
const createResolutionHost = (host, membership, onMismatch) => ({
    ...host,
    resolveModuleNames(names, importer, reused, redirectedReference, options, source) {
        const abort = (reason) => {
            onMismatch(importer, names, `Aborted per-usage module mode association for "${importer}": ${reason}.`);
            return names.map(() => undefined);
        };
        const entries = source === undefined ? [] : (0, workspace_resolution_entries_1.collectResolutionEntries)(source);
        if (source === undefined || Boolean(reused?.length) || names.length !== entries.length || !names.every((name, i) => name === entries[i]?.text)) {
            return abort(`expected ${entries.length} specifier(s), received ${names.length}${reused?.length ? ` with ${reused.length} reused` : ""}`);
        }
        if (host.resolveModuleNames !== undefined) {
            const delegated = host.resolveModuleNames(names, importer, reused, redirectedReference, options, source);
            return Array.isArray(delegated) && delegated.length === names.length ? delegated : abort(`host returned ${Array.isArray(delegated) ? delegated.length : 0} resolution(s) for ${names.length} specifier(s)`);
        }
        return names.map((name, index) => resolveWithPolicy(name, importer, options, host, (0, exports.resolutionModeForUsage)(source, entries[index], options, host), membership, redirectedReference) ?? undefined);
    },
});
const isArrayInput = (value) => Array.isArray(value);
const isUncapturedArray = (entries) => entries.some((entry) => typeof entry === "object" && entry !== null && "path" in entry && !("detail" in entry));
const unpackLimits = (limits) => {
    if (limits === undefined)
        return { omitted: [], emit: () => { } };
    if (typeof limits === "function")
        return { omitted: [], emit: limits };
    if (isArrayInput(limits))
        return isUncapturedArray(limits)
            ? { omitted: limits, emit: () => { } }
            : { omitted: [], emit: (limit) => { if (!Object.isFrozen(limits))
                    limits.push(limit); } };
    const { omitted = [], limits: sink, onLimit } = limits;
    return { omitted, emit: (limit) => { if (sink !== undefined && !Object.isFrozen(sink))
            sink.push(limit); onLimit?.(limit); } };
};
/** Create a unified captured resolver exposing site resolution, compiler host, and alignment limits. */
const createCapturedResolver = (project, membership, limits) => {
    const rootDirectory = project.getFileSystem().getCurrentDirectory();
    const { omitted, emit } = unpackLimits(limits);
    const host = withOmittedFiles((0, exports.projectResolutionHost)(project), rootDirectory, omitted);
    const alignmentLimits = [];
    const resolveOne = ({ compilerOptions, importer, mode, redirectedReference, specifier, usage }) => {
        if (specifier === undefined)
            return null;
        const options = compilerOptions ?? project.getCompilerOptions();
        const importerPath = node_path_1.default.resolve(rootDirectory, typeof importer === "string" ? importer : importer.fileName);
        const importerSource = typeof importer === "string" ? project.getSourceFile(importerPath)?.compilerNode : importer;
        const targetUsage = usage ?? (typeof specifier === "string" ? undefined : specifier);
        const resolvedMode = mode ?? (targetUsage !== undefined && importerSource !== undefined
            ? (0, exports.resolutionModeForUsage)(importerSource, targetUsage, options, host)
            : ts_morph_1.ts.getImpliedNodeFormatForFile(importerPath, undefined, host, options));
        return resolveWithPolicy(typeof specifier === "string" ? specifier : specifier.text, importerPath, options, host, resolvedMode, membership, redirectedReference);
    };
    const isOptions = (value) => typeof value === "object" && value !== null && "importer" in value && !("kind" in value);
    const resolveSpecifier = (first, importer, modeOrUsage, redirectedReference) => isOptions(first) ? resolveOne(first) : resolveOne({
        importer: importer, redirectedReference, specifier: first,
        ...(typeof modeOrUsage === "number" ? { mode: modeOrUsage } : modeOrUsage !== undefined ? { usage: modeOrUsage } : {}),
    });
    const resolutionHost = createResolutionHost(host, membership, (containingFile, _names, detail) => {
        const limit = { detail, kind: "not-collected", location: { file: toRelativeFile(rootDirectory, containingFile) }, provider: "typescript" };
        alignmentLimits.push(limit);
        emit(limit);
    });
    return { alignmentLimits, resolutionHost, resolveSpecifier };
};
exports.createCapturedResolver = createCapturedResolver;
/** Attach the ts-morph-supported legacy hook without assigning modes to uncertain syntax positions. */
const workspaceResolutionHost = (files, host, onAlignmentFailure, membership) => createResolutionHost(withOmittedFiles(host, files.root, files.provenance.limits), membership, (importer, names) => {
    onAlignmentFailure(importer, names);
});
exports.workspaceResolutionHost = workspaceResolutionHost;
