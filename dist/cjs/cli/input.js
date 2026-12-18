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
exports.openInput = exports.providersFor = exports.EVIDENCE_FLAGS = exports.INPUT_FLAGS = void 0;
/** Purpose: Capture the revision or directory a command names and open the engine over it, with the providers its sources need. */
const node_crypto_1 = require("node:crypto");
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const source_globs_1 = require("../core/source-globs");
const engine_1 = require("../engine");
const capture_limits_1 = require("../engine/capture-limits");
const open_1 = require("../engine/open");
const provider_1 = require("../engine/provider");
const languages_1 = require("../languages");
const tree_sitter_1 = require("../tree-sitter");
const wgsl_1 = require("../wgsl");
const snapshot_1 = require("../snapshot");
const git_1 = require("../snapshot/git");
const args_1 = require("./args");
exports.INPUT_FLAGS = ["--rev", "--repo", "--dir", "--tsconfig", "--cache-dir"];
exports.EVIDENCE_FLAGS = ["--history-base", "--profile", "--source-root", "--runtime-manifest"];
const isRegisteredSource = (filePath) => languages_1.LANGUAGE_REGISTRY.some((entry) => (0, provider_1.isProviderInput)(entry.id, filePath));
const capture = (flags) => {
    const extra = { capture: (filePath) => (0, snapshot_1.defaultCapture)(filePath) || isRegisteredSource(filePath) ||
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
const loadTreeSitterProvider = async (entry) => {
    const row = (0, tree_sitter_1.getTreeSitterTable)(entry.id);
    if (row === undefined) {
        return (0, engine_1.unavailable)(entry.id, `${entry.displayName} files exist but no tree-sitter query table is registered`);
    }
    try {
        const { Language } = await Promise.resolve().then(() => __importStar(require("web-tree-sitter")));
        const runtime = await (0, tree_sitter_1.loadTreeSitterLanguage)(row, {
            loadLanguage: (wasmPath) => Language.load(node_fs_1.default.readFileSync(wasmPath)),
            wasmPath: (0, tree_sitter_1.grammarWasmPath)(entry.id),
        });
        return (0, tree_sitter_1.createTreeSitterProvider)(row, { runtime });
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return (0, engine_1.unavailable)(entry.id, error instanceof open_1.ProviderUnavailable ? message : `${entry.displayName} files exist but ${message}`);
    }
};
const loadLanguageProvider = async (entry, snapshot, tsconfig) => {
    switch (entry.collector) {
        case "typescript":
            return snapshot.files[tsconfig] !== undefined
                ? (0, engine_1.typescript)({ tsconfig })
                : (0, engine_1.unavailable)("typescript", `TypeScript files exist but ${tsconfig} was not captured; pass --tsconfig`);
        case "rust": {
            const loaded = await loadRustParser();
            return loaded !== undefined
                ? (0, engine_1.rust)({ parser: loaded.parser, parserKey: loaded.parserKey })
                : (0, engine_1.unavailable)("rust", "Rust files exist but web-tree-sitter could not load the bundled Rust grammar");
        }
        case "wgsl":
            return (await loadWgslProvider()) ??
                (0, engine_1.unavailable)("wgsl", "WGSL files exist but the bundled Naga IR parser could not load");
        case "yaml":
            return (0, engine_1.yaml)();
        case "tree-sitter":
            return loadTreeSitterProvider(entry);
        case "none":
            return (0, engine_1.unavailable)(entry.id, `${entry.displayName} files exist but no grammar is installed`);
    }
};
const ALL_PROVIDERS = languages_1.LANGUAGE_REGISTRY.map(({ id }) => id);
const providerExtensions = (name) => provider_1.providerGlobs[name].flatMap((glob) => {
    const brace = /\.(\{[a-z\d,]+\})$/iu.exec(glob);
    if (brace !== null)
        return brace[1].slice(1, -1).split(",");
    const plain = /\.([a-z\d]+)$/iu.exec(glob);
    return plain === null ? [] : [plain[1]];
});
const expandBraceOnce = (pattern) => {
    const open = pattern.indexOf("{");
    const close = open < 0 ? -1 : pattern.indexOf("}", open);
    if (open < 0 || close < 0)
        return [pattern];
    const prefix = pattern.slice(0, open);
    const suffix = pattern.slice(close + 1);
    return pattern.slice(open + 1, close).split(",").map((choice) => `${prefix}${choice}${suffix}`);
};
const expandBraces = (pattern) => {
    let results = [pattern];
    for (let pass = 0; pass < 4 && results.some((item) => item.includes("{")); pass += 1) {
        results = results.flatMap(expandBraceOnce).slice(0, 32);
    }
    return results;
};
const globMatchesProviderExtension = (name, glob) => expandBraces(glob).some((expanded) => {
    const match = /\.([a-z\d]+)$/iu.exec(expanded);
    return match !== null && (0, provider_1.isProviderInput)(name, `__probe__.${match[1]}`);
});
const uncapturedDirectoryMatchesGlob = (dir, name, glob) => {
    const pattern = (0, source_globs_1.globRegex)(glob);
    const candidates = [];
    for (const ext of providerExtensions(name)) {
        candidates.push(`${dir}/__probe__.${ext}`, `${dir}/__probe__/__probe__.${ext}`);
        for (const expanded of expandBraces(glob)) {
            const replaceWildcards = (value) => value
                .replace(/\/\*\*$/u, `/__probe__.${ext}`)
                .replace(/\/\*$/u, `/__probe__.${ext}`)
                .replace(/^\*\*$/u, `__probe__.${ext}`)
                .replace(/\*\*/gu, "__probe__")
                .replace(/\*/gu, "__probe__")
                .replace(/\?/gu, "x");
            const probed = replaceWildcards(expanded);
            candidates.push(probed, `${probed}.${ext}`);
            if (expanded.startsWith("**/")) {
                const inner = replaceWildcards(expanded.slice(3));
                candidates.push(`${dir}/${inner}`, `${dir}/${inner}.${ext}`);
            }
        }
    }
    return candidates.some((candidate) => (candidate === dir || candidate.startsWith(`${dir}/`)) &&
        pattern.test(candidate) &&
        (0, provider_1.isProviderInput)(name, candidate));
};
const neededProviders = (snapshot, paths, steps) => {
    if (steps === undefined || steps.some(([name]) => name === "repositoryFiles"))
        return undefined;
    const detected = new Set(ALL_PROVIDERS.filter((name) => paths.some((filePath) => (0, provider_1.isProviderInput)(name, filePath))));
    const providerStep = steps.find((step) => step[0] === "provider");
    if (providerStep !== undefined && ALL_PROVIDERS.includes(providerStep[1])) {
        const chosen = providerStep[1];
        if (detected.has(chosen))
            return new Set([chosen]);
    }
    const hasRust = detected.has("rust");
    const first = steps[0];
    if (first === undefined)
        return undefined;
    if ((first[0] === "packages" && first[1]?.kind === "crate") || (first[0] === "extensions" && first[1]?.kind === "cargo-lint")) {
        return hasRust ? new Set(["rust"]) : undefined;
    }
    if (first[0] === "files") {
        const filter = (0, capture_limits_1.filesStepFilter)(first);
        if (filter.crate !== undefined)
            return hasRust ? new Set(["rust"]) : undefined;
        if (filter.globs !== undefined) {
            const patterns = filter.globs.map(source_globs_1.globRegex);
            const matched = new Set();
            for (const name of detected) {
                if (paths.some((filePath) => (0, provider_1.isProviderInput)(name, filePath) && patterns.some((pattern) => pattern.test(filePath)))) {
                    matched.add(name);
                }
                else if (filter.globs.some((glob) => globMatchesProviderExtension(name, glob))) {
                    matched.add(name);
                }
                else if (snapshot.uncaptured.some((entry) => entry.kind === "directory" && entry.reason !== "dependency-or-vcs-directory" &&
                    !(0, source_globs_1.isExcludedDirectory)(entry.path, provider_1.excluded) && filter.globs.some((glob) => uncapturedDirectoryMatchesGlob(entry.path, name, glob)))) {
                    matched.add(name);
                }
            }
            if (matched.size > 0)
                return matched;
        }
    }
    return undefined;
};
/** The providers the snapshot has sources for; one that cannot start stays in the list as `unavailable`, so queries over its files say not-collected. */
const providersFor = async (snapshot, tsconfig, steps) => {
    const providers = [];
    const paths = [...Object.keys(snapshot.files), ...snapshot.uncaptured.map((entry) => entry.path)];
    const needed = neededProviders(snapshot, paths, steps);
    const want = (name) => needed === undefined || needed.has(name);
    for (const entry of languages_1.LANGUAGE_REGISTRY) {
        if (want(entry.id) && paths.some((filePath) => (0, provider_1.isProviderInput)(entry.id, filePath))) {
            providers.push(await loadLanguageProvider(entry, snapshot, tsconfig));
        }
    }
    return providers;
};
exports.providersFor = providersFor;
const openInput = async (flags, steps) => {
    const cacheDir = flags.values.get("--cache-dir");
    let cacheOptions;
    if (cacheDir !== undefined) {
        const gitSource = flags.values.has("--rev") || flags.values.has("--runtime-manifest");
        const analysedRoot = node_path_1.default.resolve(gitSource ? (flags.values.get("--repo") ?? ".") : (flags.values.get("--dir") ?? "."));
        let cacheRepositoryRoot = analysedRoot;
        try {
            cacheRepositoryRoot = (0, git_1.runGitCapture)(analysedRoot, ["rev-parse", "--show-toplevel"]).toString("utf8").trim();
        }
        catch {
            // A directory snapshot outside Git uses its requested root.
        }
        cacheOptions = { cacheDirectory: (0, snapshot_1.assertCacheDirectoryOutsideRoots)(cacheDir, [cacheRepositoryRoot]), cacheRepositoryRoot };
    }
    const snapshot = capture(flags);
    const providers = await (0, exports.providersFor)(snapshot, flags.values.get("--tsconfig") ?? "tsconfig.json", steps);
    if (providers.length === 0 && snapshot.evidence === undefined)
        throw new args_1.UsageError("No supported source files were found in this input.");
    return { engine: (0, engine_1.openEngine)(snapshot, {
            ...cacheOptions,
            providers,
        }), snapshot };
};
exports.openInput = openInput;
