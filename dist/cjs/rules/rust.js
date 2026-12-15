"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.runRustArchitecture = void 0;
/** Purpose: Compose the shared Rust architecture checks with caller-owned layer and SQL policy. */
const node_path_1 = __importDefault(require("node:path"));
const core_1 = require("../core");
const querying_1 = require("../querying");
const reporting_1 = require("../reporting");
const rust_1 = require("../rust");
const sqlKeyword = /\b(?:SELECT|INSERT|UPDATE|DELETE|FROM|WHERE|JOIN|VALUES|RETURNING|CREATE|ALTER|DROP|TRUNCATE)\b/u;
const sqlStatement = /\b(?:select\s[\s\S]*\sfrom|insert\s+into|update\s+\S+\s+set|delete\s+from)\b/iu;
const inScopeRustPath = /^(?:src|tests)\/.*\.rs$/u;
/**
 * Run common Rust checks and print findings using the standard formatter. The parser runtime remains optional until called.
 * Returns 0 when clean and 1 when policy findings are printed; analysis failures throw.
 */
const runRustArchitecture = async (options) => {
    const rootDirectory = node_path_1.default.resolve(options.rootDirectory);
    const { Language, Parser } = await Promise.resolve().then(() => __importStar(require("web-tree-sitter")));
    let parser = options.parser;
    let ownedParser;
    try {
        if (parser === undefined) {
            await Parser.init();
            parser = new Parser();
            ownedParser = parser;
            parser.setLanguage(await Language.load((0, rust_1.rustParserWasmPath)()));
        }
        const activeParser = parser;
        const roleFor = (filePath) => options.rolePrefixes?.find(({ prefix }) => filePath.startsWith(prefix))?.role ?? (0, hierarchy_1.topLevelModule)("src", filePath);
        const rustFileMetricsQuery = (0, querying_1.createRepositoryFileQuery)({
            excludeDirectory: (directory) => directory === "target" || !(0, querying_1.isRepositoryFilePath)(directory),
            id: "rust-file-metrics",
            include: (filePath) => inScopeRustPath.test(filePath),
        });
        const rules = [
            ...(options.sql === undefined ? [] : [sqlFindings(new RegExp(options.sql.homePattern, "u"), options.sql.ruleId, options.sql.guidance)]),
            rustCaptureLimitFindings,
            inlineTestFindings,
            (0, hierarchy_1.hierarchyFindings)({
                allowedRuntimeDependencies: Object.entries(options.layers).filter(([, targets]) => targets.length > 0)
                    .map(([source, targets]) => ({ source, targets })),
                branches: "top-level-module",
                crossBranchGuidance: options.layerGuidance,
                roleFor,
                sourceRoots: ["src"],
            }),
            moduleCycleFindings,
            (0, file_lines_1.fileLinesFindings)({ include: ["src/**/*.rs", "tests/**/*.rs"], maxLines: options.maxLines ?? 250 }, rustFileMetricsQuery.key),
        ];
        const findings = (0, core_1.runArchitecture)(rootDirectory, {
            layers: [{ name: "source", path: "src" }],
            moduleKind: (filePath) => filePath.startsWith("tests/") || /^src\/(?:.*\/)?tests\.rs$/u.test(filePath) ? "test" : "production",
            queries: [(0, rust_1.createRustSourceTreeQuery)(activeParser), (0, rust_1.createRustSyntaxQuery)(activeParser), rustFileMetricsQuery],
            rules,
            sourceGlobs: ["src/**/*.rs", "tests/**/*.rs"],
            sourceRoots: ["."],
        });
        if (findings.length > 0) {
            console.error((0, reporting_1.formatFindings)(findings));
            return 1;
        }
        console.log("Architecture rules: no findings.");
        return 0;
    }
    finally {
        ownedParser?.delete();
    }
};
exports.runRustArchitecture = runRustArchitecture;
const rustCaptureLimitFindings = (model) => model.provenance.limits
    .filter(({ kind, path: filePath }) => kind !== "directory" && inScopeRustPath.test(filePath))
    .map(({ path: filePath, reason }) => (0, core_1.finding)("rust-file-not-captured", filePath, `${filePath} was not analyzed because snapshot capture omitted it (${reason}).`, "Architecture checks cannot report a clean result when an in-scope Rust file is missing from the snapshot.", "Ensure all in-scope Rust files are regular in-root files within the capture budget."));
const inlineTestFindings = (model) => model.facts.read(rust_1.rustSyntaxFactsKey)
    .filter((fact) => fact.kind === "test-module" && fact.inline)
    .map(({ filePath, line, column }) => (0, core_1.finding)("inline-test-module", filePath, `${filePath} declares an inline #[cfg(test)] module.`, "Inline test modules grow production files and mix test setup into the code under review.", "Move the tests to tests/ (or a `mod tests;` file) and test through the public API.", line, column));
const moduleCycleFindings = (model) => model.graph.stronglyConnectedComponents(model.moduleEdges.toArray()).map(({ modules, witness }) => (0, core_1.finding)("module-cycle", witness[0].consumer, `Modules ${modules.join(", ")} depend on each other in a cycle (${witness.map(({ consumer, target }) => `${consumer} -> ${target}`).join("; ")}).`, "A cycle makes the modules one unit: none can be understood, tested or moved without the others.", "Move the shared item into the module both depend on, or pass it in from the parent that wires them.", witness[0].line, witness[0].column));
const sqlFindings = (sqlHome, ruleId, guidance) => (model) => model.facts.read(rust_1.rustSyntaxFactsKey)
    .filter((fact) => fact.kind === "string-literal" && !sqlHome.test(fact.filePath) && (sqlKeyword.test(fact.text) || sqlStatement.test(fact.text)))
    .map(({ filePath, line, column, text }) => (0, core_1.finding)(ruleId, filePath, `${filePath} holds SQL text outside its declared SQL home: "${text.slice(0, 60)}".`, guidance.why, guidance.how, line, column));
const file_lines_1 = require("./file-lines");
const hierarchy_1 = require("./hierarchy");
