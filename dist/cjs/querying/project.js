"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerQuerySources = exports.loadQueryProject = exports.openCapturedProject = void 0;
/** Purpose: Open one captured TypeScript project with deterministic root registration and no disk access. */
const node_path_1 = __importDefault(require("node:path"));
const ts_morph_1 = require("ts-morph");
const source_globs_1 = require("../core/source-globs");
const snapshot_1 = require("../snapshot");
const project_options_1 = require("./project-options");
const snapshot_host_1 = require("./snapshot-host");
const source_resolution_1 = require("./source-resolution");
const workspace_membership_1 = require("./workspace-membership");
const defaultExcludedDirectories = ["dist", "target", "node_modules"];
const sourceExtensionPattern = /\.(?:[cm]?[jt]sx?)$/iu;
const compareStrings = (left, right) => left < right ? -1 : left > right ? 1 : 0;
const withinRoot = (files, filePath) => {
    const absolutePath = node_path_1.default.resolve(files.root, filePath);
    if (files.relative(absolutePath) === undefined)
        throw new Error(`Typed query path escapes the configured root: ${filePath}`);
    return absolutePath;
};
const registerCapturedFile = (files, host, project, filePath) => {
    const absolute = withinRoot(files, filePath);
    if (!files.fileExists(absolute))
        throw new Error("the captured source is unavailable");
    const source = project.addSourceFileAtPath(absolute);
    // ts-morph's host omits the format supplied by TypeScript's native host.
    source.compilerNode.impliedNodeFormat = ts_morph_1.ts.getImpliedNodeFormatForFile(source.getFilePath(), undefined, host, project.getCompilerOptions());
};
const discoverRootFiles = (files, excludedDirectories, globs) => {
    if (globs !== undefined) {
        return [...new Set(globs.flatMap((glob) => (0, source_globs_1.filesForPattern)(files, glob, excludedDirectories)))]
            .filter((filePath) => !(0, project_options_1.isDeclarationFile)(filePath))
            .sort(compareStrings);
    }
    return files.listFiles()
        .filter((filePath) => files.text(filePath) !== undefined &&
        sourceExtensionPattern.test(filePath) &&
        !(0, project_options_1.isDeclarationFile)(filePath) &&
        !(0, source_globs_1.isExcludedDirectory)(node_path_1.default.posix.dirname(filePath), excludedDirectories))
        .sort(compareStrings);
};
/** Open a single captured options-only Project over the snapshot host with deterministic root registration. */
const openCapturedProject = (snapshot, options = {}) => {
    const baseFiles = snapshot instanceof snapshot_1.SnapshotFileSystem ? snapshot : new snapshot_1.SnapshotFileSystem(snapshot);
    const files = (0, project_options_1.scopeSnapshotFileSystem)(baseFiles, options.excludePaths);
    const review = options.mode === "review" || options.review === true;
    const explicitConfig = options.tsconfig ?? options.tsConfigFilePath;
    const autoDetect = options.autoDetectConfig ?? review;
    const tsconfig = explicitConfig !== undefined ? explicitConfig : (autoDetect ? (0, project_options_1.detectCapturedConfig)(files) : undefined);
    const resolved = (0, project_options_1.queryProjectOptions)(files, tsconfig, options.compilerOptions, review);
    options.onConfigDiagnostics?.(resolved.diagnostics);
    const host = (0, source_resolution_1.moduleResolutionHost)(files);
    const customResolutionHost = options.resolutionHost;
    const membership = customResolutionHost === undefined ? (0, workspace_membership_1.workspaceMembership)(files) : undefined;
    const resolutionHost = customResolutionHost !== undefined
        ? (_defaultHost, getCompilerOptions) => customResolutionHost(host, getCompilerOptions)
        : membership !== undefined && membership.members.size > 0
            ? () => (0, source_resolution_1.workspaceResolutionHost)(files, host, () => { }, membership)
            : undefined;
    const project = new ts_morph_1.Project({
        compilerOptions: resolved.compilerOptions,
        // TypeScript preserves the declaring config directory for inherited paths.
        defaultCompilerOptions: { pathsBasePath: files.root },
        fileSystem: (0, snapshot_host_1.snapshotFileSystemHost)(files),
        ...(resolutionHost === undefined ? {} : { resolutionHost }),
        skipAddingFilesFromTsConfig: true,
    });
    const excludedDirectories = options.excludedDirectories ?? defaultExcludedDirectories;
    const rootPaths = options.sourceModules !== undefined
        ? [...new Set(options.sourceModules.map(({ filePath }) => filePath))]
            .filter((filePath) => !(0, project_options_1.isExcludedPath)(filePath, options.excludePaths ?? []))
            .sort(compareStrings)
        : discoverRootFiles(files, excludedDirectories, options.globs);
    for (const filePath of rootPaths) {
        registerCapturedFile(files, host, project, filePath);
    }
    if (options.supportPaths !== undefined && options.supportPaths.length > 0) {
        const failures = (0, exports.registerQuerySources)(files, project, options.supportPaths);
        if (failures.length > 0) {
            throw new Error(`Captured support source unavailable (${failures[0].file}): ${failures[0].detail}`);
        }
    }
    return {
        diagnostics: resolved.diagnostics,
        options: resolved.compilerOptions,
        project,
    };
};
exports.openCapturedProject = openCapturedProject;
/** Load only selected modules; config/source paths must remain inside the snapshot root. */
const loadQueryProject = (files, tsConfigFilePath, sourceModules, compilerOptions, review = false, onConfigDiagnostics) => (0, exports.openCapturedProject)(files, {
    autoDetectConfig: false,
    compilerOptions,
    onConfigDiagnostics,
    review,
    sourceModules,
    tsConfigFilePath,
}).project;
exports.loadQueryProject = loadQueryProject;
/** Register explicit captured support sources individually, retaining the project when one path is unavailable. */
const registerQuerySources = (files, project, sourcePaths) => {
    const host = (0, source_resolution_1.moduleResolutionHost)(files);
    const failures = [];
    for (const file of [...new Set(sourcePaths)].sort(compareStrings)) {
        try {
            registerCapturedFile(files, host, project, file);
        }
        catch (error) {
            failures.push({ detail: error.message, file });
        }
    }
    return failures;
};
exports.registerQuerySources = registerQuerySources;
