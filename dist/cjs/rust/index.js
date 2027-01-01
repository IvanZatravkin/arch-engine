"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createRustSyntaxQuery = exports.createRustSourceTreeQuery = exports.collectRustParseLimits = exports.rustSyntaxFactsKey = exports.cachedRustParser = exports.rustArchitectureFactsKey = exports.createRustArchitectureQuery = exports.collectRustArchitectureFacts = exports.collectRustCrateTree = exports.rustParserWasmPath = exports.RUST_PARSER_ASSET = void 0;
/**
 * Purpose: Provide Rust source facts for architecture rules, read from tree-sitter syntax trees.
 *
 * The caller owns parser setup: await web-tree-sitter's `Parser.init()`, load `rustParserWasmPath()` with `Language.load`,
 * call `setLanguage`, and pass the `Parser`. The grammar is bundled; web-tree-sitter remains an optional peer dependency.
 */
const node_path_1 = __importDefault(require("node:path"));
const source_tree_1 = require("../querying/source-tree");
const querying_1 = require("../querying");
const facts_1 = require("./facts");
const modules_1 = require("./modules");
const syntax_1 = require("./syntax");
var wasm_1 = require("./wasm");
Object.defineProperty(exports, "RUST_PARSER_ASSET", { enumerable: true, get: function () { return wasm_1.RUST_PARSER_ASSET; } });
Object.defineProperty(exports, "rustParserWasmPath", { enumerable: true, get: function () { return wasm_1.rustParserWasmPath; } });
var crate_tree_1 = require("./crate-tree");
Object.defineProperty(exports, "collectRustCrateTree", { enumerable: true, get: function () { return crate_tree_1.collectRustCrateTree; } });
var architecture_1 = require("./architecture");
Object.defineProperty(exports, "collectRustArchitectureFacts", { enumerable: true, get: function () { return architecture_1.collectRustArchitectureFacts; } });
Object.defineProperty(exports, "createRustArchitectureQuery", { enumerable: true, get: function () { return architecture_1.createRustArchitectureQuery; } });
Object.defineProperty(exports, "rustArchitectureFactsKey", { enumerable: true, get: function () { return architecture_1.rustArchitectureFactsKey; } });
var syntax_2 = require("./syntax");
Object.defineProperty(exports, "cachedRustParser", { enumerable: true, get: function () { return syntax_2.cachedRustParser; } });
/** Key of the facts read by `createRustSyntaxQuery`. */
exports.rustSyntaxFactsKey = (0, querying_1.defineFactKey)("rust-syntax");
const collectRustParseLimits = (parser, context) => context.sourceModules.flatMap(({ filePath }) => {
    const text = context.files.text(filePath);
    if (text === undefined)
        return [];
    const parsed = parser.parse(text);
    try {
        const root = parsed?.rootNode;
        return root === undefined || root.hasError
            ? [{ file: filePath, detail: root === undefined ? "Rust parser returned no syntax tree" : "tree-sitter-rust recovered from parse errors; some facts in this file may be missing" }]
            : [];
    }
    finally {
        parsed?.delete?.();
    }
});
exports.collectRustParseLimits = collectRustParseLimits;
/**
 * Creates the `source-tree` query for a Rust crate set; register it instead of the TypeScript `sourceTreeQuery`
 * (one `source-tree` query per run). Source globs select `.rs` files, and each must be reachable by `mod` from a crate
 * root (`#[path]` and `#[cfg]`-alternate declarations are handled). Facts: modules with file-level declarations (`exported` means exactly `pub`), directories, and `use`
 * edges between module files. Classes, inheritance, exports and object maps stay empty. Without `reportModuleLimit`, it
 * throws on a `mod` with no file in the population, a file no crate root reaches, or `super` above a crate root; with
 * limit callbacks, affected files and unresolved `use` paths are recorded as limits and collection continues.
 */
const createRustSourceTreeQuery = (parser, crates = [], dependencies = [], reportModuleLimit, reportUseLimit, inlineUsePaths = false, attributeAnchoredSpans = false) => ({
    cacheKey: JSON.stringify(["rust-source-tree-u6-v7", inlineUsePaths === true, attributeAnchoredSpans === true]),
    collect(context) {
        const localParser = (0, syntax_1.cachedRustParser)(parser, false);
        try {
            const loaded = (0, modules_1.loadRustModules)(context, localParser, crates, reportModuleLimit);
            const byFile = new Map();
            for (const mod of loaded) {
                const group = byFile.get(mod.filePath) ?? [];
                group.push(mod);
                byFile.set(mod.filePath, group);
            }
            const modules = [...byFile.values()].map((group) => {
                const first = group[0];
                const isCrateRoot = group.some((mod) => mod.isCrateRoot);
                const crateRootKind = group.find((mod) => mod.crateRootKind !== undefined)?.crateRootKind;
                const allReachableViaCfgTest = group.every((mod) => mod.allReachableViaCfgTest);
                const submoduleTargets = Object.assign({}, ...group.map((mod) => mod.submoduleTargets));
                return (0, source_tree_1.sourceModuleFact)(context, { filePath: first.filePath, kind: first.kind }, (0, querying_1.canonicalPath)(context.files, node_path_1.default.join(context.rootDirectory, first.filePath)), (0, facts_1.moduleAst)(first.tree, first.filePath, context.includeEndPositions, attributeAnchoredSpans), {
                    allReachableViaCfgTest,
                    ...(crateRootKind === undefined ? {} : { crateRootKind }),
                    isCrateRoot,
                    ...(first.modulePath === undefined ? {} : { modulePath: first.modulePath }),
                    submoduleTargets,
                });
            });
            const useLimits = [];
            const { callResolutions: rustCallResolutions, edges: consumers, useSites: rustUses } = (0, modules_1.resolveRustUses)(loaded, useLimits, dependencies, crates, reportModuleLimit === undefined && reportUseLimit === undefined, inlineUsePaths);
            if (reportUseLimit !== undefined)
                for (const limit of useLimits)
                    reportUseLimit(limit);
            return [{
                    classes: [],
                    consumers,
                    declarations: modules.flatMap(({ ast }) => ast.declarations),
                    directories: (0, source_tree_1.collectDirectories)(context, modules),
                    exports: [],
                    inheritance: [],
                    modules,
                    objectMaps: [],
                    rustCallResolutions,
                    rustUses,
                }];
        }
        finally {
            localParser.dispose();
        }
    },
    key: querying_1.sourceTreeFactsKey,
});
exports.createRustSourceTreeQuery = createRustSourceTreeQuery;
/**
 * Creates the query for `rustSyntaxFactsKey`: every string literal (with its text and whether it sits inside a macro or
 * test code) and every `#[cfg(test)]` module, so a rule can decide which literals are SQL and where tests may live.
 * It parses each population file itself and needs no module tree.
 */
const createRustSyntaxQuery = (parser) => ({
    collect: (context) => context.sourceModules.flatMap(({ filePath }) => (0, syntax_1.withParsedRust)(parser, context, filePath, (root) => (0, facts_1.syntaxFacts)(root, filePath, context.includeEndPositions))),
    key: exports.rustSyntaxFactsKey,
});
exports.createRustSyntaxQuery = createRustSyntaxQuery;
