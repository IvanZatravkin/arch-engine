"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.grammarWasmPath = void 0;
/** Purpose: Resolve vendored tree-sitter WebAssembly grammar paths without touching disk APIs. */
const node_path_1 = __importDefault(require("node:path"));
const languages_1 = require("../languages");
const grammarWasmPath = (languageId) => {
    const entry = (0, languages_1.getLanguage)(languageId);
    const file = entry?.collector === "tree-sitter" ? entry.grammar?.wasmFile : undefined;
    if (file === undefined)
        throw new Error(`No vendored tree-sitter WASM grammar is registered for "${languageId}".`);
    return node_path_1.default.resolve(__dirname, "grammars", file);
};
exports.grammarWasmPath = grammarWasmPath;
