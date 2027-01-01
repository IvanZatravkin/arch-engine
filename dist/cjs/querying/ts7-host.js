"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.withTs7Host = exports.acquireTs7Host = void 0;
/** Purpose: Own one synchronous TypeScript program and all its handles for a captured side. */
const node_path_1 = __importDefault(require("node:path"));
const ast_1 = require("typescript7/ast");
const fs_1 = require("typescript7/fs");
const sync_1 = require("typescript7/sync");
const ts7_libraries_1 = require("../snapshot/ts7-libraries");
const ts7_config_1 = require("./ts7-config");
const ts7_host_files_1 = require("./ts7-host-files");
const ts7_dependency_view_1 = require("./ts7-dependency-view");
const ts7_resolution_1 = require("./ts7-resolution");
const selectedRoots = (input, bytes) => {
    const roots = new Set();
    const supportFailures = [];
    const syntaxOnly = (file) => input.importsOnly && /\.json$/iu.test(file);
    const add = (file, support, omitRoot = false) => {
        const absolute = node_path_1.default.resolve(input.files.root, file);
        const detail = input.files.relative(absolute) === undefined ? `Typed query path escapes the configured root: ${file}`
            : !bytes.has(absolute) ? "the captured source is unavailable" : undefined;
        if (detail === undefined) {
            if (!omitRoot)
                roots.add(absolute);
        }
        else if (support)
            supportFailures.push({ file, detail });
        else
            throw new Error(`Captured source unavailable (${file}): ${detail}`);
    };
    for (const file of input.sourceModules.map(({ filePath }) => filePath).sort())
        add(file, false, syntaxOnly(file));
    for (const file of [...new Set(input.supportPaths)].sort())
        add(file, true);
    for (const file of [...new Set(input.declarationPaths)].sort())
        add(file, false);
    const verify = (sources, options) => {
        const missing = (file) => !sources.has(input.files.relative(file));
        const requireRoot = (file) => {
            if (missing(file))
                throw new Error(`TypeScript omitted a captured program root: ${file}`);
        };
        // Imports can select JSON resources. Disabled JS also supplies syntax outside the checker.
        const requireJs = input.review || (options.allowJs ?? options.checkJs);
        for (const { filePath } of input.sourceModules) {
            if (syntaxOnly(filePath))
                continue;
            if (requireJs || !/\.(?:[cm]?js|jsx)$/iu.test(filePath))
                requireRoot(filePath);
        }
        for (const file of input.declarationPaths)
            requireRoot(file);
        for (const file of [...new Set(input.supportPaths)].sort()) {
            if (roots.has(node_path_1.default.resolve(input.files.root, file)) && missing(file)) {
                supportFailures.push({ file, detail: "TypeScript omitted this support file from the program" });
            }
        }
    };
    return { roots: [...roots], supportFailures, verify };
};
const fetchSources = (api, program, files, bytes) => {
    const names = program.getSourceFileNames().filter((name) => bytes.has(name));
    const sources = new Map();
    for (let i = 0; i < names.length; i += 64) {
        const batch = names.slice(i, i + 64);
        const results = api.batch(...batch.map((name) => program.getSourceFile.gen(name)));
        for (const source of results) {
            if (source === undefined)
                throw new Error("A captured program source could not be materialized.");
            const file = files.relative(source.fileName);
            if (file !== undefined)
                sources.set(file, source);
        }
    }
    return sources;
};
const syntaxMessages = (files, errors) => {
    const affected = new Set();
    const messages = errors.map((error) => {
        const file = error.fileName === undefined ? undefined : files.relative(error.fileName);
        if (file !== undefined)
            affected.add(file);
        const line = error.startPosition?.line;
        return `${file ?? "<project>"}${line === undefined ? "" : `:${line + 1}`}: ${error.text}`;
    });
    return { messages, syntacticDiagnostics: [...affected].sort() };
};
const syntaxLookup = (input, api, sources, bytes, dispose) => {
    const selected = new Set(input.sourceModules.map(({ filePath }) => input.files.relative(filePath)));
    const parsed = new Map();
    return (file) => {
        const relative = input.files.relative(file);
        if (relative === undefined)
            return undefined;
        const known = sources.get(relative) ?? parsed.get(relative);
        if (known || !selected.has(relative) || !/\.(?:[cm]?js|jsx|json)$/iu.test(relative))
            return known;
        const absolute = input.files.absolute(relative);
        const text = bytes.get(absolute);
        if (text === undefined)
            throw new Error(`Captured source unavailable (${relative})`);
        const scriptKind = /\.json$/iu.test(relative) ? ast_1.ScriptKind.JSON
            : /\.jsx$/iu.test(relative) ? ast_1.ScriptKind.JSX : ast_1.ScriptKind.JS;
        const lease = api.createSourceFile(absolute, text, { scriptKind });
        dispose(() => lease.dispose());
        parsed.set(relative, lease.sourceFile);
        return lease.sourceFile;
    };
};
const acquireTs7Host = (input) => {
    const { files } = input;
    const { executable, libraries, defaultLibPath } = (0, ts7_libraries_1.loadTs7Libraries)();
    const bytes = (0, ts7_host_files_1.capturedBytes)(input, libraries);
    const { roots, supportFailures, verify } = selectedRoots(input, bytes);
    const closed = (0, ts7_host_files_1.closedFileSystem)(bytes);
    const dependencies = files.provenance.dependencyTypes === "installed"
        ? (0, ts7_dependency_view_1.dependencyInputs)(files, bytes, libraries, closed) : undefined;
    const api = new sync_1.API({
        tsserverPath: executable,
        cwd: files.root, fs: dependencies?.callbacks ?? closed, runExternalCode: false, useCaseSensitiveFileNames: true,
    });
    const releases = [() => api.close()];
    const dispose = (release) => { releases.push(release); };
    const close = () => {
        const errors = [];
        while (releases.length) {
            try {
                releases.pop()();
            }
            catch (error) {
                errors.push(error);
            }
        }
        if (errors.length)
            throw new AggregateError(errors, "Failed to release TypeScript resources.");
    };
    try {
        let config = (0, ts7_config_1.capturedCompilerOptions)(api, input, bytes);
        if (input.requireValidConfig && config.diagnostics.length) {
            throw new Error(`Invalid TypeScript config (${input.tsconfig}): ${config.diagnostics.join("\n")}`);
        }
        const libFiles = (0, ts7_host_files_1.libraryRoots)(config.options, libraries, defaultLibPath);
        const options = { ...config.options, lib: undefined, noLib: true };
        const fileSystem = dependencies ? fs_1.createFileSystemLayer : fs_1.createFileSystem;
        const bootstrap = api.createSnapshot({ fileSystem: fileSystem([...bytes, ...libraries]) });
        dispose(() => bootstrap.dispose());
        const resolver = (0, ts7_resolution_1.createTs7Resolver)(api, bootstrap, files, bytes, options, config.baseUrl, dispose, dependencies);
        const snapshot = api.createSnapshot({
            fileSystem: (0, fs_1.createFileSystemFromSnapshot)(bootstrap),
            createPrograms: [{
                    rootFiles: [...roots, ...libFiles], compilerOptions: resolver.options, options: { moduleResolver: resolver.moduleResolver },
                }],
        });
        dispose(() => snapshot.dispose());
        const [program] = snapshot.operation.createdPrograms;
        // The parser retains removed targets as numeric values. TS5108 is a program diagnostic.
        const { target } = resolver.options;
        if (target !== undefined && target < sync_1.ScriptTarget.ES2015) {
            const removed = program.getProgramDiagnostics().find(({ code, text }) => code === 5108 && text.includes("target="));
            const error = removed ? `TS${removed.code}: ${removed.text}` : `Unsupported TypeScript target: ${target}`;
            if (!input.review || input.requireValidConfig) {
                throw new Error(`Invalid TypeScript config (${input.tsconfig}): ${error}`);
            }
            config = { ...config, error, diagnostics: [...config.diagnostics, error], configuredFiles: Object.freeze([]) };
        }
        const project = snapshot.getProject(program.id);
        if (project === undefined)
            throw new Error("TypeScript did not return the requested captured program.");
        const sources = fetchSources(api, program, files, bytes);
        verify(sources, resolver.options);
        const { messages, syntacticDiagnostics } = syntaxMessages(files, program.getSyntacticDiagnostics());
        const resolutionOf = resolver.bind(program, sources);
        const dependencyPathOf = (source) => {
            const file = dependencies?.pathOf(source.fileName);
            return file !== undefined && program.getSourceFile(source.fileName) === source ? file : undefined;
        };
        const host = {
            files, api, program, checker: project.checker, sources, resolutionOf, supportFailures, syntacticDiagnostics,
            options: resolver.options, configuredFiles: config.configuredFiles, resolveFrom: resolver.resolveFrom,
            syntaxFor: syntaxLookup(input, api, sources, bytes, dispose),
            diagnostics: [...config.diagnostics, ...messages], resolutionLimits: resolver.limits,
            resolutionLimitsFor: resolver.limitsFor,
            isLibrary: (source) => libraries.has(source.fileName),
            dependencyPathOf, isDependency: (source) => dependencyPathOf(source) !== undefined,
            ...(config.error === undefined ? {} : { configError: config.error }),
            ...(config.baseUrl === undefined ? {} : { baseUrlCompatibility: "typescript-5.9" }),
        };
        return { host, close };
    }
    catch (error) {
        close();
        throw error;
    }
};
exports.acquireTs7Host = acquireTs7Host;
const withTs7Host = (input, run) => {
    const lease = (0, exports.acquireTs7Host)(input);
    try {
        return run(lease.host);
    }
    finally {
        lease.close();
    }
};
exports.withTs7Host = withTs7Host;
