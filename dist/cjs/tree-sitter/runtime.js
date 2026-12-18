"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.loadTreeSitterLanguage = exports.clearTreeSitterRuntimeCache = void 0;
/** Purpose: Initialize web-tree-sitter once, cache one parser and compiled query per language, and map load errors. */
const node_crypto_1 = require("node:crypto");
const web_tree_sitter_1 = require("web-tree-sitter");
const open_1 = require("../engine/open");
const wasm_1 = require("./wasm");
let initPromise;
const runtimeCache = new Map();
const errorMessage = (error) => error instanceof Error ? error.message : String(error);
const ensureInit = () => {
    initPromise ??= web_tree_sitter_1.Parser.init().catch((error) => {
        initPromise = undefined;
        throw error;
    });
    return initPromise;
};
const clearTreeSitterRuntimeCache = () => {
    runtimeCache.clear();
};
exports.clearTreeSitterRuntimeCache = clearTreeSitterRuntimeCache;
const loadUncached = async (row, wasmPath, grammarSha256, querySha256, options) => {
    try {
        await (options?.init !== undefined ? options.init() : ensureInit());
    }
    catch (error) {
        throw new open_1.ProviderUnavailable(`Tree-sitter runtime initialization failed for ${row.language.displayName}: ${errorMessage(error)}`);
    }
    let language;
    try {
        language = await (options?.loadLanguage !== undefined
            ? options.loadLanguage(wasmPath)
            : web_tree_sitter_1.Language.load(options?.wasmBytes ?? wasmPath));
    }
    catch (error) {
        throw new open_1.ProviderUnavailable(`Could not load ${row.language.displayName} tree-sitter grammar from ${wasmPath}: ${errorMessage(error)}`);
    }
    const parser = options?.parser ?? new web_tree_sitter_1.Parser();
    try {
        parser.setLanguage(language);
    }
    catch (error) {
        throw new open_1.ProviderUnavailable(`Incompatible ${row.language.displayName} tree-sitter grammar ABI: ${errorMessage(error)}`);
    }
    let query;
    try {
        query = options?.compileQuery !== undefined ? options.compileQuery(language, row.query) : new web_tree_sitter_1.Query(language, row.query);
    }
    catch (error) {
        throw new open_1.ProviderUnavailable(`Failed to compile ${row.language.displayName} tree-sitter query: ${errorMessage(error)}`);
    }
    return { grammarSha256, languageId: row.language.id, parser, query, querySha256 };
};
const loadTreeSitterLanguage = (row, options) => {
    let wasmPath;
    try {
        wasmPath = options?.wasmPath ?? (0, wasm_1.grammarWasmPath)(row.language.id);
    }
    catch (error) {
        return Promise.reject(new open_1.ProviderUnavailable(`Missing ${row.language.displayName} tree-sitter grammar path: ${errorMessage(error)}`));
    }
    const querySha256 = (0, node_crypto_1.createHash)("sha256").update(row.query).digest("hex");
    const grammarSha256 = options?.grammarSha256 ?? row.language.grammar?.sha256 ?? "unknown";
    const cacheable = options?.parser === undefined && options?.init === undefined &&
        options?.compileQuery === undefined && options?.wasmBytes === undefined;
    const cacheKey = `${row.language.id}\0${wasmPath}\0${grammarSha256}\0${querySha256}`;
    if (!cacheable)
        return loadUncached(row, wasmPath, grammarSha256, querySha256, options);
    const existing = runtimeCache.get(cacheKey);
    if (existing !== undefined)
        return existing;
    const created = loadUncached(row, wasmPath, grammarSha256, querySha256, options).catch((error) => {
        runtimeCache.delete(cacheKey);
        throw error;
    });
    runtimeCache.set(cacheKey, created);
    return created;
};
exports.loadTreeSitterLanguage = loadTreeSitterLanguage;
