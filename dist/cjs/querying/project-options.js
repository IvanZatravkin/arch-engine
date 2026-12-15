"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.queryProjectOptions = exports.readCapturedConfig = exports.scopeSnapshotFileSystem = exports.detectCapturedConfig = exports.isExcludedPath = exports.isDeclarationFile = exports.NO_INPUTS_DIAGNOSTIC_CODE = void 0;
/** Purpose: Parse captured TypeScript configuration and scope snapshot hosts without disk access. */
const node_path_1 = __importDefault(require("node:path"));
const ts_morph_1 = require("ts-morph");
const source_globs_1 = require("../core/source-globs");
const source_resolution_1 = require("./source-resolution");
exports.NO_INPUTS_DIAGNOSTIC_CODE = 18003;
const declarationFilePattern = /\.d\.[cm]?ts$/iu;
const reviewBaseDefaults = {
    jsx: ts_morph_1.ts.JsxEmit.Preserve,
    module: ts_morph_1.ts.ModuleKind.ESNext,
    moduleResolution: ts_morph_1.ts.ModuleResolutionKind.Bundler,
    target: ts_morph_1.ts.ScriptTarget.ESNext,
};
const reviewForcedOptions = {
    allowJs: true,
    noEmit: true,
    skipLibCheck: true,
};
const diagnosticText = (diagnostic) => {
    const message = ts_morph_1.ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
    return diagnostic.code > 0 ? `TS${diagnostic.code}: ${message}` : message;
};
const normalizeRelative = (value) => node_path_1.default.posix.normalize(value.replace(/\\/gu, "/")).replace(/^\.\//u, "").replace(/\/+$/u, "");
const hasGlobTokens = (pattern) => /[*?{]/u.test(pattern);
const compileExcludeMatcher = (patterns) => {
    const normalized = patterns.map(normalizeRelative).filter((entry) => entry.length > 0 && entry !== ".");
    const matchers = normalized.map((entry) => hasGlobTokens(entry)
        ? { kind: "glob", regex: (0, source_globs_1.globRegex)(entry) }
        : { kind: "prefix", prefix: entry });
    return (relativePath) => {
        const clean = normalizeRelative(relativePath);
        if (clean === "." || clean === "")
            return false;
        return matchers.some((matcher) => matcher.kind === "glob"
            ? matcher.regex.test(clean)
            : clean === matcher.prefix || clean.startsWith(`${matcher.prefix}/`));
    };
};
const isDeclarationFile = (filePath) => declarationFilePattern.test(filePath);
exports.isDeclarationFile = isDeclarationFile;
const isExcludedPath = (relativePath, excludePaths) => excludePaths.length > 0 && compileExcludeMatcher(excludePaths)(relativePath);
exports.isExcludedPath = isExcludedPath;
const detectCapturedConfig = (files) => {
    for (const candidate of ["tsconfig.json", "jsconfig.json"]) {
        if (files.fileExists(files.absolute(candidate)))
            return candidate;
    }
    return undefined;
};
exports.detectCapturedConfig = detectCapturedConfig;
/** Hide excluded paths from both directory enumeration and compiler host lookups. */
const scopeSnapshotFileSystem = (files, excludePaths) => {
    if (excludePaths === undefined || excludePaths.length === 0)
        return files;
    const isExcluded = compileExcludeMatcher(excludePaths);
    const isHidden = (absolutePath) => {
        const relative = files.relative(absolutePath);
        return relative !== undefined && isExcluded(relative);
    };
    return new Proxy(files, {
        get(target, property) {
            if (property === "fileExists")
                return (file) => !isHidden(file) && target.fileExists(file);
            if (property === "readFile")
                return (file) => (isHidden(file) ? undefined : target.readFile(file));
            if (property === "text")
                return (relative) => (isExcluded(relative) ? undefined : target.text(relative));
            if (property === "listFiles")
                return () => target.listFiles().filter((file) => !isExcluded(file));
            if (property === "directoryExists") {
                return (directory) => !isHidden(directory) && target.directoryExists(directory);
            }
            if (property === "exists")
                return (entry) => !isHidden(entry) && target.exists(entry);
            if (property === "readDirectory") {
                return (directory) => {
                    const base = target.relative(directory);
                    if (base === undefined || isExcluded(base))
                        return [];
                    return target.readDirectory(directory).filter(({ name }) => !isExcluded(base === "" ? name : `${base}/${name}`));
                };
            }
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
        },
    });
};
exports.scopeSnapshotFileSystem = scopeSnapshotFileSystem;
/** Validate and read one captured TypeScript/JavaScript config file without touching disk. */
const readCapturedConfig = (files, tsconfigFilePath, host = (0, source_resolution_1.moduleResolutionHost)(files)) => {
    if (tsconfigFilePath.trim().length === 0) {
        throw new Error("TypeScript config path must be non-empty.");
    }
    const configPath = node_path_1.default.resolve(files.root, tsconfigFilePath);
    if (files.relative(configPath) === undefined) {
        throw new Error(`TypeScript config path escapes the snapshot root: ${tsconfigFilePath}`);
    }
    if (!files.fileExists(configPath)) {
        throw new Error(`TypeScript config is unavailable in snapshot: ${tsconfigFilePath}`);
    }
    const read = ts_morph_1.ts.readConfigFile(configPath, host.readFile);
    return {
        config: (read.config ?? {}),
        configPath,
        ...(read.error === undefined ? {} : { error: diagnosticText(read.error) }),
    };
};
exports.readCapturedConfig = readCapturedConfig;
/** Config extends, relative paths, and file discovery all resolve against this captured root. */
const queryProjectOptions = (files, tsconfigFilePath, compilerOptions = {}, review = false) => {
    const host = (0, source_resolution_1.moduleResolutionHost)(files);
    const read = tsconfigFilePath === undefined ? undefined : (0, exports.readCapturedConfig)(files, tsconfigFilePath, host);
    if (!review && read?.error !== undefined) {
        throw new Error(`Invalid TypeScript config (${tsconfigFilePath}): ${read.error}`);
    }
    const parsed = read === undefined
        ? undefined
        : ts_morph_1.ts.parseJsonConfigFileContent(read.config, {
            ...host,
            readDirectory: (rootDir, extensions, _excludes, _includes, depth) => {
                const resolvedRoot = node_path_1.default.resolve(files.root, rootDir);
                const prefix = resolvedRoot.endsWith(node_path_1.default.sep) ? resolvedRoot : `${resolvedRoot}${node_path_1.default.sep}`;
                return files.listFiles()
                    .map((file) => files.absolute(file))
                    .filter((file) => files.fileExists(file))
                    .filter((file) => file.startsWith(prefix) || file === resolvedRoot)
                    .filter((file) => extensions === undefined || extensions.some((extension) => file.endsWith(extension)))
                    .filter((file) => depth === undefined || node_path_1.default.relative(resolvedRoot, file).split(node_path_1.default.sep).length <= depth + 1);
            },
            useCaseSensitiveFileNames: true,
        }, node_path_1.default.dirname(read.configPath), undefined, read.configPath);
    return {
        compilerOptions: {
            ...(review ? reviewBaseDefaults : {}),
            ...parsed?.options,
            ...compilerOptions,
            pathsBasePath: compilerOptions.pathsBasePath ?? parsed?.options.pathsBasePath ?? files.root,
            ...(review ? reviewForcedOptions : {}),
        },
        diagnostics: [
            ...(read?.error === undefined ? [] : [read.error]),
            ...(parsed?.errors.filter(({ code }) => code !== exports.NO_INPUTS_DIAGNOSTIC_CODE).map(diagnosticText) ?? []),
        ],
    };
};
exports.queryProjectOptions = queryProjectOptions;
