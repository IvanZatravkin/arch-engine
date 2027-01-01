"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.memberOptions = exports.capturedCompilerOptions = void 0;
/** Purpose: Preserve the declaring directory of captured config options, including removed baseUrl semantics. */
const node_path_1 = __importDefault(require("node:path"));
const ast_1 = require("typescript7/ast");
const sync_1 = require("typescript7/sync");
const diagnosticText = (error) => `TS${error.code}: ${error.text}`;
const recordOf = (value) => typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
/** Protocol objects need not preserve JSONC declaration order. Only keys break a pattern tie. */
const declaredOrder = (text, paths) => {
    const scanner = (0, ast_1.createScanner)(true, undefined, text);
    const order = [];
    for (let token = scanner.scan(); token !== ast_1.SyntaxKind.EndOfFile; token = scanner.scan()) {
        if (token !== ast_1.SyntaxKind.StringLiteral)
            continue;
        const key = scanner.getTokenValue();
        if (Object.hasOwn(paths, key) && scanner.lookAhead(() => scanner.scan() === ast_1.SyntaxKind.ColonToken && scanner.scan() === ast_1.SyntaxKind.OpenBracketToken))
            order.push(key);
    }
    return order;
};
/** TS7 has no effective baseUrl in normalized options. Resolve it at its own declaration, before merging. */
const pathOrigins = (api, bytes, configFile) => {
    const visited = new Map();
    const visit = (file) => {
        const previous = visited.get(file);
        if (previous !== undefined)
            return previous;
        visited.set(file, {});
        const config = recordOf(api.readConfigFile(file).config);
        const directory = node_path_1.default.dirname(file);
        const parents = Array.isArray(config.extends) ? config.extends : [config.extends];
        let result = {};
        for (const parent of parents) {
            if (typeof parent !== "string" || (!parent.startsWith(".") && !node_path_1.default.isAbsolute(parent)))
                continue;
            const base = node_path_1.default.resolve(directory, parent);
            const parentFile = [base, `${base}.json`, node_path_1.default.join(base, "tsconfig.json")].find((name) => bytes.has(name));
            if (parentFile !== undefined)
                result = { ...result, ...visit(parentFile) };
        }
        const { paths, baseUrl } = recordOf(config.compilerOptions);
        if (typeof baseUrl === "string")
            result = { ...result, baseUrl: node_path_1.default.resolve(directory, baseUrl) };
        if (paths !== undefined) {
            result = { ...result, pathsBasePath: directory, pathOrder: declaredOrder(bytes.get(file), recordOf(paths)) };
        }
        visited.set(file, result);
        return result;
    };
    return visit(configFile);
};
const absolutePaths = (paths, base, order = []) => {
    const keys = new Set([...order, ...Object.keys(paths)]);
    return Object.fromEntries([...keys].filter((name) => Object.hasOwn(paths, name)).map((name) => [
        name, paths[name].map((target) => node_path_1.default.resolve(base, target)),
    ]));
};
const defaultResolution = (module) => {
    if (module === sync_1.ModuleKind.NodeNext)
        return sync_1.ModuleResolutionKind.NodeNext;
    if (module === sync_1.ModuleKind.Node16 || module === sync_1.ModuleKind.Node18 || module === sync_1.ModuleKind.Node20) {
        return sync_1.ModuleResolutionKind.Node16;
    }
    return sync_1.ModuleResolutionKind.Bundler;
};
const capturedCompilerOptions = (api, input, bytes) => {
    const { files, tsconfig, review } = input;
    const configFile = tsconfig === undefined ? undefined : node_path_1.default.resolve(files.root, tsconfig);
    if (configFile !== undefined) {
        if (!tsconfig?.trim())
            throw new Error("TypeScript config path must be non-empty.");
        if (files.relative(configFile) === undefined)
            throw new Error(`TypeScript config path escapes the snapshot root: ${tsconfig}`);
        if (!bytes.has(configFile))
            throw new Error(`TypeScript config is unavailable in snapshot: ${tsconfig}`);
    }
    const syntax = configFile === undefined ? undefined : api.readConfigFile(configFile).error;
    const error = syntax === undefined ? undefined : diagnosticText(syntax);
    if (!review && error !== undefined)
        throw new Error(`Invalid TypeScript config (${tsconfig}): ${error}`);
    const parsed = configFile === undefined || error !== undefined ? undefined : api.parseConfigFile(configFile);
    const origins = configFile === undefined || error !== undefined ? {} : pathOrigins(api, bytes, configFile);
    const overrides = input.compilerOptions;
    const { pathsBasePath, ...portable } = overrides ?? {};
    delete portable.configFile;
    const options = {
        ...(review ? { target: sync_1.ScriptTarget.ESNext, module: sync_1.ModuleKind.ESNext, jsx: sync_1.JsxEmit.Preserve, strict: true } : {}),
        ...parsed?.options, ...portable, configFilePath: configFile,
        ...(review ? { allowJs: true, skipLibCheck: true } : {}),
        noEmit: true,
    };
    const baseUrl = overrides?.baseUrl === undefined ? origins.baseUrl : node_path_1.default.resolve(files.root, overrides.baseUrl);
    if (options.paths !== undefined) {
        const pathDirectory = pathsBasePath ?? (overrides?.paths ? files.root : origins.pathsBasePath);
        options.paths = absolutePaths(options.paths, baseUrl ?? node_path_1.default.resolve(files.root, pathDirectory ?? "."), overrides?.paths ? undefined : origins.pathOrder);
    }
    delete options.baseUrl;
    delete options.plugins;
    options.moduleResolution ??= defaultResolution(options.module);
    const diagnostics = parsed?.errors?.filter(({ code, text }) => code !== 18003 && !(baseUrl !== undefined && code === 5102 && text.includes("baseUrl"))).map(diagnosticText) ?? [];
    if (error !== undefined)
        diagnostics.unshift(error);
    // Config membership is independent of the review roots and the compiler's transitive closure.
    const configuredFiles = [];
    if (!diagnostics.length) {
        for (const file of parsed?.fileNames ?? []) {
            const relative = files.relative(file);
            if (relative !== undefined && bytes.has(file))
                configuredFiles.push(relative);
        }
    }
    return { options, baseUrl, diagnostics, error, configuredFiles: Object.freeze(configuredFiles) };
};
exports.capturedCompilerOptions = capturedCompilerOptions;
/** A package's source mapping belongs to its own config. Conditions and module mode belong to the caller. */
const memberOptions = (api, bytes, directory, caller) => {
    const configFilePath = ["tsconfig.json", "jsconfig.json"].map((file) => node_path_1.default.join(directory, file))
        .find((file) => bytes.has(file));
    if (configFilePath === undefined)
        return caller;
    if (api.readConfigFile(configFilePath).error !== undefined)
        return undefined;
    const { errors, options } = api.parseConfigFile(configFilePath);
    if (errors?.some(({ code, text }) => code !== 18003 && !(code === 5102 && text.includes("baseUrl"))))
        return undefined;
    return {
        ...caller, configFilePath, rootDir: options.rootDir, outDir: options.outDir,
        declarationDir: options.declarationDir ?? caller.declarationDir,
    };
};
exports.memberOptions = memberOptions;
