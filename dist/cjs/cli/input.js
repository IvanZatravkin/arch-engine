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
exports.openInput = exports.EVIDENCE_FLAGS = exports.INPUT_FLAGS = void 0;
/** Purpose: Capture the revision or directory a command names and open the engine over it, with the providers its sources need. */
const node_crypto_1 = require("node:crypto");
const node_child_process_1 = require("node:child_process");
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const engine_1 = require("../engine");
const provider_1 = require("../engine/provider");
const wgsl_1 = require("../wgsl");
const snapshot_1 = require("../snapshot");
const args_1 = require("./args");
exports.INPUT_FLAGS = ["--rev", "--repo", "--dir", "--tsconfig", "--cache-dir"];
exports.EVIDENCE_FLAGS = ["--history-base", "--profile", "--source-root", "--runtime-manifest"];
const capture = (flags) => {
    const extra = { capture: (filePath) => (0, snapshot_1.defaultCapture)(filePath) ||
            ["rust", "wgsl", "python", "go", "yaml"].some((name) => (0, provider_1.isProviderInput)(name, filePath)) ||
            filePath === "Cargo.toml" || filePath.endsWith("/Cargo.toml") ||
            filePath === "wesl.toml" || filePath.endsWith("/wesl.toml") };
    const rev = flags.values.get("--rev");
    const repo = flags.values.get("--repo") ?? ".";
    const base = flags.values.get("--history-base");
    const profilePath = flags.values.get("--profile");
    const manifest = flags.values.get("--runtime-manifest");
    const sourceRoot = flags.values.get("--source-root");
    if (sourceRoot !== undefined && (profilePath === undefined || !sourceRoot.trim())) {
        throw new args_1.UsageError("--source-root needs a directory path and requires --profile.");
    }
    if (profilePath !== undefined && manifest !== undefined)
        throw new args_1.UsageError("Use --profile or --runtime-manifest.");
    if ((base !== undefined || profilePath !== undefined) && !rev?.trim())
        throw new args_1.UsageError("--history-base and --profile require --rev.");
    if (manifest !== undefined && flags.values.has("--dir"))
        throw new args_1.UsageError("--runtime-manifest requires pinned Git source.");
    const specified = rev === undefined ? undefined : (0, snapshot_1.captureGit)(repo, rev, extra);
    const manifestProfile = manifest === undefined ? undefined : (0, snapshot_1.captureCpuProfile)({ manifest, revision: specified?.revision });
    if (specified !== undefined || manifestProfile !== undefined) {
        const snapshot = specified ?? (0, snapshot_1.captureGit)(repo, manifestProfile.revision, extra);
        const history = base === undefined ? undefined : (0, snapshot_1.captureGitHistory)(repo, base, snapshot.revision);
        const profile = profilePath === undefined ? manifestProfile : (0, snapshot_1.captureCpuProfile)({
            profile: profilePath, revision: snapshot.revision, sourceRoot: sourceRoot ?? node_fs_1.default.realpathSync(repo),
        });
        return history === undefined && profile === undefined ? snapshot : (0, snapshot_1.withCapturedEvidence)(snapshot, { history, profile });
    }
    const dir = flags.values.get("--dir") ?? ".";
    return (0, snapshot_1.captureDirectory)(dir, node_path_1.default.basename(node_path_1.default.resolve(dir)), extra);
};
const loadRustParser = async () => {
    try {
        const { Language, Parser } = await Promise.resolve().then(() => __importStar(require("web-tree-sitter")));
        await Parser.init();
        const wasm = node_fs_1.default.readFileSync((0, engine_1.rustParserWasmPath)());
        const parser = new Parser();
        parser.setLanguage(await Language.load(wasm));
        return { parser, parserKey: `tree-sitter-rust:${(0, node_crypto_1.createHash)("sha256").update(wasm).digest("hex")}` };
    }
    catch {
        return undefined;
    }
};
const loadGoProvider = async () => {
    try {
        const { Language, Parser } = await Promise.resolve().then(() => __importStar(require("web-tree-sitter")));
        await Parser.init();
        const wasm = node_fs_1.default.readFileSync(require.resolve("tree-sitter-go/tree-sitter-go.wasm"));
        const tags = node_fs_1.default.readFileSync(require.resolve("tree-sitter-go/queries/tags.scm"), "utf8");
        const parser = new Parser();
        parser.setLanguage(await Language.load(wasm));
        const digest = (input) => (0, node_crypto_1.createHash)("sha256").update(input).digest("hex");
        const { createGoParser, go } = await Promise.resolve().then(() => __importStar(require("../go")));
        return go({ parser: createGoParser(parser, tags), parserKey: `tree-sitter-go:${digest(wasm)}:${digest(tags)}` });
    }
    catch {
        return undefined;
    }
};
const loadPythonProvider = async () => {
    try {
        const { Language, Parser } = await Promise.resolve().then(() => __importStar(require("web-tree-sitter")));
        await Parser.init();
        const wasm = node_fs_1.default.readFileSync(require.resolve("tree-sitter-python/tree-sitter-python.wasm"));
        const tags = node_fs_1.default.readFileSync(require.resolve("tree-sitter-python/queries/tags.scm"), "utf8");
        const parser = new Parser();
        parser.setLanguage(await Language.load(wasm));
        const digest = (input) => (0, node_crypto_1.createHash)("sha256").update(input).digest("hex");
        const { createPythonParser, python } = await Promise.resolve().then(() => __importStar(require("../python")));
        return python({ parser: createPythonParser(parser, tags), parserKey: `tree-sitter-python:${digest(wasm)}:${digest(tags)}` });
    }
    catch {
        return undefined;
    }
};
const loadWgslProvider = async () => {
    try {
        const wasm = node_fs_1.default.readFileSync(require.resolve("../wgsl/naga_bridge.wasm"));
        const parserKey = `naga-ir-30.0.2:${(0, node_crypto_1.createHash)("sha256").update(wasm).digest("hex")}`;
        return (0, engine_1.wgsl)({ parser: (0, wgsl_1.createNagaOnlyWgslParser)(wasm, parserKey) });
    }
    catch {
        return undefined;
    }
};
/** The providers the snapshot has sources for; one that cannot start stays in the list as `unavailable`, so queries over its files say not-collected. */
const providersFor = async (snapshot, tsconfig) => {
    const providers = [];
    const paths = [...Object.keys(snapshot.files), ...snapshot.uncaptured.map((entry) => entry.path)];
    if (paths.some((filePath) => (0, provider_1.isProviderInput)("typescript", filePath))) {
        providers.push(snapshot.files[tsconfig] !== undefined ? (0, engine_1.typescript)({ tsconfig })
            : (0, engine_1.unavailable)("typescript", `TypeScript files exist but ${tsconfig} was not captured; pass --tsconfig`));
    }
    if (paths.some((filePath) => (0, provider_1.isProviderInput)("rust", filePath))) {
        const loaded = await loadRustParser();
        providers.push(loaded !== undefined ? (0, engine_1.rust)({ parser: loaded.parser, parserKey: loaded.parserKey })
            : (0, engine_1.unavailable)("rust", "Rust files exist but web-tree-sitter could not load the bundled Rust grammar"));
    }
    for (const name of ["wgsl", "python", "go", "yaml"]) {
        if (paths.some((filePath) => (0, provider_1.isProviderInput)(name, filePath))) {
            if (name === "yaml")
                providers.push((0, engine_1.yaml)());
            else if (name === "go") {
                providers.push(await loadGoProvider() ?? (0, engine_1.unavailable)(name, "Go files exist but web-tree-sitter and tree-sitter-go are not installed"));
            }
            else if (name === "wgsl") {
                providers.push(await loadWgslProvider() ?? (0, engine_1.unavailable)(name, "WGSL files exist but the bundled Naga IR parser could not load"));
            }
            else if (name === "python") {
                providers.push(await loadPythonProvider() ?? (0, engine_1.unavailable)(name, "Python files exist but web-tree-sitter and tree-sitter-python are not installed"));
            }
            else
                providers.push((0, engine_1.unavailable)(name, `${name} files exist but this CLI has no configured provider for them`));
        }
    }
    return providers;
};
const openInput = async (flags) => {
    const cacheDir = flags.values.get("--cache-dir");
    let cacheOptions;
    if (cacheDir !== undefined) {
        const gitSource = flags.values.has("--rev") || flags.values.has("--runtime-manifest");
        const analysedRoot = node_path_1.default.resolve(gitSource ? (flags.values.get("--repo") ?? ".") : (flags.values.get("--dir") ?? "."));
        let cacheRepositoryRoot = analysedRoot;
        try {
            cacheRepositoryRoot = (0, node_child_process_1.execFileSync)("git", ["-C", analysedRoot, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
        }
        catch {
            // A directory snapshot outside Git uses its requested root.
        }
        cacheOptions = { cacheDirectory: (0, snapshot_1.assertCacheDirectoryOutsideRoots)(cacheDir, [cacheRepositoryRoot]), cacheRepositoryRoot };
    }
    const snapshot = capture(flags);
    const providers = await providersFor(snapshot, flags.values.get("--tsconfig") ?? "tsconfig.json");
    if (providers.length === 0 && snapshot.evidence === undefined)
        throw new args_1.UsageError("No supported source files were found in this input.");
    return { engine: (0, engine_1.openEngine)(snapshot, {
            ...cacheOptions,
            providers,
        }), snapshot };
};
exports.openInput = openInput;
