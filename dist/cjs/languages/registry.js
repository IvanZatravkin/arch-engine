"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.knownLanguageIds = exports.treeSitterLanguageEntries = exports.allSourceExtensions = exports.languageForPath = exports.getLanguage = exports.LANGUAGE_REGISTRY = exports.RUBY_GRAMMAR_ASSET = exports.GO_GRAMMAR_ASSET = exports.PYTHON_GRAMMAR_ASSET = exports.RUST_GRAMMAR_ASSET = void 0;
/** Purpose: Single canonical registry of source languages, extensions, collectors, and grammar assets. */
const node_path_1 = __importDefault(require("node:path"));
const wasm_1 = require("../rust/wasm");
exports.RUST_GRAMMAR_ASSET = {
    abiVersion: wasm_1.RUST_PARSER_GRAMMAR.abiVersion,
    copyright: wasm_1.RUST_PARSER_GRAMMAR.copyright,
    id: wasm_1.RUST_PARSER_ASSET.package,
    language: "rust",
    licence: wasm_1.RUST_PARSER_ASSET.license,
    packageName: wasm_1.RUST_PARSER_ASSET.package,
    sha256: wasm_1.RUST_PARSER_GRAMMAR.sha256,
    upstreamTag: wasm_1.RUST_PARSER_ASSET.tag,
    version: wasm_1.RUST_PARSER_ASSET.version,
    wasmFile: wasm_1.RUST_PARSER_ASSET.file,
};
exports.PYTHON_GRAMMAR_ASSET = {
    abiVersion: 15, copyright: "Copyright (c) 2016 Max Brunsfeld", id: "tree-sitter-python",
    language: "python", licence: "MIT", packageName: "tree-sitter-python",
    sha256: "16108b50df4ee9a30168794252ab55e7c93bfc5765d7fa0aa3e335752c515f47",
    upstreamTag: "v0.25.0", version: "0.25.0", wasmFile: "tree-sitter-python.wasm",
};
exports.GO_GRAMMAR_ASSET = {
    abiVersion: 15, copyright: "Copyright (c) 2014 Max Brunsfeld", id: "tree-sitter-go",
    language: "go", licence: "MIT", packageName: "tree-sitter-go",
    sha256: "9504573f352b20be7f2f1911754d710622aedc15afff16d5ed8fb5645681aee7",
    upstreamTag: "v0.25.0", version: "0.25.0", wasmFile: "tree-sitter-go.wasm",
};
exports.RUBY_GRAMMAR_ASSET = {
    abiVersion: 14, copyright: "Copyright (c) 2016 Rob Rix", id: "tree-sitter-ruby",
    language: "ruby", licence: "MIT", packageName: "tree-sitter-ruby",
    sha256: "09a96427d7c72f0613ed470cd9812223fc4a91d6a9c025c0235cc6bd59ff96f4",
    upstreamTag: "v0.23.1", version: "0.23.1", wasmFile: "tree-sitter-ruby.wasm",
};
const globsFor = (extensions) => {
    const bare = extensions.map((ext) => ext.slice(1));
    return bare.length === 1 ? [`**/*.${bare[0]}`] : [`**/*.{${bare.join(",")}}`];
};
const entry = (id, displayName, extensions, collector, extra) => ({
    collector, displayName, extensions, id, sourceGlobs: globsFor(extensions), ...extra,
});
exports.LANGUAGE_REGISTRY = [
    entry("typescript", "TypeScript", [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"], "typescript"),
    entry("rust", "Rust", [".rs"], "rust", { grammar: exports.RUST_GRAMMAR_ASSET }),
    entry("wgsl", "WGSL", [".wgsl", ".wesl"], "wgsl"),
    entry("yaml", "YAML", [".yaml", ".yml"], "yaml"),
    entry("python", "Python", [".py"], "tree-sitter", { grammar: exports.PYTHON_GRAMMAR_ASSET }),
    entry("go", "Go", [".go"], "tree-sitter", { grammar: exports.GO_GRAMMAR_ASSET }),
    entry("ruby", "Ruby", [".rb"], "tree-sitter", { bareCallsAmbiguous: true, grammar: exports.RUBY_GRAMMAR_ASSET }),
    entry("c", "C", [".c", ".h"], "none"),
    entry("cpp", "C++", [".cc", ".cpp", ".cxx", ".hh", ".hpp", ".hxx"], "none"),
    entry("csharp", "C#", [".cs"], "none"),
    entry("java", "Java", [".java"], "none"),
    entry("kotlin", "Kotlin", [".kt", ".kts"], "none"),
    entry("swift", "Swift", [".swift"], "none"),
    entry("php", "PHP", [".php"], "none"),
    entry("shell", "Shell", [".sh", ".bash", ".zsh"], "none"),
    entry("sql", "SQL", [".sql"], "none"),
    entry("lua", "Lua", [".lua"], "none"),
    entry("elixir", "Elixir", [".ex", ".exs"], "none"),
    entry("zig", "Zig", [".zig"], "none"),
    entry("scala", "Scala", [".scala"], "none"),
    entry("dart", "Dart", [".dart"], "none"),
    entry("haskell", "Haskell", [".hs"], "none"),
    entry("ocaml", "OCaml", [".ml", ".mli"], "none"),
    entry("perl", "Perl", [".pl", ".pm"], "none"),
    entry("r", "R", [".r"], "none"),
];
const byId = new Map(exports.LANGUAGE_REGISTRY.map((item) => [item.id, item]));
const byExtension = new Map(exports.LANGUAGE_REGISTRY.flatMap((item) => item.extensions.map((ext) => [ext, item])));
const SOURCE_EXTENSIONS = exports.LANGUAGE_REGISTRY.flatMap((item) => item.extensions.map((ext) => ext.slice(1)));
const TREE_SITTER_ENTRIES = exports.LANGUAGE_REGISTRY.filter((item) => item.collector === "tree-sitter");
const LANGUAGE_IDS = exports.LANGUAGE_REGISTRY.map((item) => item.id);
const getLanguage = (id) => byId.get(id);
exports.getLanguage = getLanguage;
const languageForPath = (filePath) => {
    const ext = node_path_1.default.posix.extname(filePath);
    if (!ext)
        return undefined;
    const exact = byExtension.get(ext);
    if (exact !== undefined)
        return exact;
    const folded = byExtension.get(ext.toLowerCase());
    return folded !== undefined && folded.collector !== "typescript" ? folded : undefined;
};
exports.languageForPath = languageForPath;
const allSourceExtensions = () => SOURCE_EXTENSIONS;
exports.allSourceExtensions = allSourceExtensions;
const treeSitterLanguageEntries = () => TREE_SITTER_ENTRIES;
exports.treeSitterLanguageEntries = treeSitterLanguageEntries;
const knownLanguageIds = () => LANGUAGE_IDS;
exports.knownLanguageIds = knownLanguageIds;
