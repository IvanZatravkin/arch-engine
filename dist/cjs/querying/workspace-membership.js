"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.workspacePackages = exports.workspaceMembership = void 0;
/** Purpose: Read captured package workspace membership without consulting the host file system. */
const node_path_1 = __importDefault(require("node:path"));
const yaml_1 = require("yaml");
const source_globs_1 = require("../core/source-globs");
const PNPM_WORKSPACE_PATH = "pnpm-workspace.yaml";
const ROOT_MANIFEST_PATH = "package.json";
const readSnapshotText = (files, relativePath) => {
    const direct = files.text(relativePath);
    if (direct !== undefined)
        return direct;
    const linked = files.snapshot.links[relativePath];
    return linked === undefined ? undefined : files.text(linked);
};
const isSnapshotPresent = (files, relativePath) => files.listFiles().includes(relativePath) ||
    files.provenance.limits.some(({ path: entryPath }) => entryPath === relativePath);
const isExcludedBySelection = (files) => files.snapshot.uncaptured.some(({ path: p }) => p === ROOT_MANIFEST_PATH) && files.snapshot.uncaptured.every(({ path: p, reason }) => p !== ROOT_MANIFEST_PATH || reason === "not-selected");
const isValidPattern = (value) => {
    if (typeof value !== "string")
        return false;
    const body = value.startsWith("!") ? value.slice(1) : value;
    return body.trim().length > 0 && !value.includes("${");
};
const parsePnpmPatterns = (text) => {
    const document = (0, yaml_1.parseDocument)(text, { schema: "core" });
    if (document.errors.length > 0) {
        return {
            ok: false,
            error: { kind: "parse-error", filePath: PNPM_WORKSPACE_PATH, detail: document.errors[0].message },
        };
    }
    if (document.warnings.length > 0) {
        return {
            ok: false,
            error: { kind: "parse-error", filePath: PNPM_WORKSPACE_PATH, detail: document.warnings[0].message },
        };
    }
    const root = document.contents;
    if (!(0, yaml_1.isMap)(root)) {
        return {
            ok: false,
            error: { kind: "parse-error", filePath: PNPM_WORKSPACE_PATH, detail: "pnpm-workspace.yaml must define a YAML mapping" },
        };
    }
    if (!root.has("packages"))
        return { ok: true, patterns: [], sourceFile: PNPM_WORKSPACE_PATH };
    const packages = root.get("packages", true);
    if (!(0, yaml_1.isSeq)(packages)) {
        return {
            ok: false,
            error: { kind: "parse-error", filePath: PNPM_WORKSPACE_PATH, detail: "pnpm-workspace.yaml must define a packages sequence" },
        };
    }
    const patterns = packages.items.map((item) => (0, yaml_1.isScalar)(item) ? item.value : undefined);
    if (!patterns.every(isValidPattern)) {
        return {
            ok: false,
            error: {
                kind: "parse-error",
                filePath: PNPM_WORKSPACE_PATH,
                detail: "pnpm-workspace.yaml packages entries must be non-empty static strings",
            },
        };
    }
    return { ok: true, patterns, sourceFile: PNPM_WORKSPACE_PATH };
};
const parsePackageJsonPatterns = (files) => {
    const text = readSnapshotText(files, ROOT_MANIFEST_PATH);
    if (text === undefined) {
        if (isSnapshotPresent(files, ROOT_MANIFEST_PATH) && !isExcludedBySelection(files)) {
            return {
                ok: false,
                error: {
                    kind: "parse-error",
                    filePath: ROOT_MANIFEST_PATH,
                    detail: "package.json is present in the snapshot inventory but was not captured",
                },
            };
        }
        return { ok: true, patterns: [], sourceFile: ROOT_MANIFEST_PATH };
    }
    let manifest;
    try {
        manifest = JSON.parse(text);
    }
    catch (error) {
        return {
            ok: false,
            error: {
                kind: "parse-error",
                filePath: ROOT_MANIFEST_PATH,
                detail: error instanceof Error ? error.message : String(error),
            },
        };
    }
    if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) {
        return {
            ok: false,
            error: { kind: "parse-error", filePath: ROOT_MANIFEST_PATH, detail: "package.json must contain a JSON object" },
        };
    }
    const workspaces = manifest.workspaces;
    if (workspaces === undefined)
        return { ok: true, patterns: [], sourceFile: ROOT_MANIFEST_PATH };
    let patterns;
    if (Array.isArray(workspaces)) {
        patterns = workspaces;
    }
    else if (typeof workspaces === "object" && workspaces !== null) {
        const packages = workspaces.packages;
        if (packages === undefined)
            return { ok: true, patterns: [], sourceFile: ROOT_MANIFEST_PATH };
        patterns = packages;
    }
    if (!Array.isArray(patterns) || !patterns.every(isValidPattern)) {
        return {
            ok: false,
            error: {
                kind: "parse-error",
                filePath: ROOT_MANIFEST_PATH,
                detail: "package.json workspaces must list non-empty static string patterns",
            },
        };
    }
    return { ok: true, patterns, sourceFile: ROOT_MANIFEST_PATH };
};
const resolvePatterns = (files) => {
    if (isSnapshotPresent(files, PNPM_WORKSPACE_PATH)) {
        const text = readSnapshotText(files, PNPM_WORKSPACE_PATH);
        if (text === undefined) {
            return {
                ok: false,
                error: {
                    kind: "parse-error",
                    filePath: PNPM_WORKSPACE_PATH,
                    detail: "pnpm-workspace.yaml is present in the snapshot inventory but was not captured",
                },
            };
        }
        return parsePnpmPatterns(text);
    }
    return parsePackageJsonPatterns(files);
};
// Strip `!` before normalizing so `..` segments cannot eat the negation prefix.
const normalizePattern = (rawBody) => {
    const body = node_path_1.default.posix.normalize(rawBody.replace(/\\/gu, "/"));
    if (body === ".." || body.startsWith("../") || node_path_1.default.posix.isAbsolute(body))
        return undefined;
    return node_path_1.default.posix.join(body, ROOT_MANIFEST_PATH);
};
const compilePattern = (pattern, matchGlob) => {
    if (matchGlob !== undefined)
        return (manifestPath) => matchGlob(pattern, manifestPath);
    const regex = (0, source_globs_1.globRegex)(pattern);
    return (manifestPath) => regex.test(manifestPath);
};
const buildMembershipPredicate = (patterns, sourceFile, matchGlob) => {
    if (patterns.length === 0)
        return { ok: true, matches: () => false };
    try {
        const includes = [];
        const excludes = [];
        for (const pattern of patterns) {
            const excluded = pattern.startsWith("!");
            const normalized = normalizePattern(excluded ? pattern.slice(1) : pattern);
            if (normalized === undefined)
                continue;
            const compiled = compilePattern(normalized, matchGlob);
            if (excluded)
                excludes.push(compiled);
            else
                includes.push(compiled);
        }
        return {
            ok: true,
            matches: (directory) => {
                const manifestPath = node_path_1.default.posix.join(directory, ROOT_MANIFEST_PATH);
                return includes.some((include) => include(manifestPath)) &&
                    !excludes.some((exclude) => exclude(manifestPath));
            },
        };
    }
    catch (error) {
        return {
            ok: false,
            error: {
                kind: "parse-error",
                filePath: sourceFile,
                detail: error instanceof Error ? error.message : String(error),
            },
        };
    }
};
/** Resolve captured workspace package membership, surfacing ambiguity and parse limits explicitly. */
const workspaceMembership = (files, matchGlob) => {
    const empty = (inputErrors = []) => ({
        ambiguous: new Map(),
        inputErrors,
        members: new Map(),
    });
    const resolved = resolvePatterns(files);
    if (!resolved.ok)
        return empty([resolved.error]);
    const predicate = buildMembershipPredicate(resolved.patterns, resolved.sourceFile, matchGlob);
    if (!predicate.ok)
        return empty([predicate.error]);
    const inputErrors = [];
    const grouped = new Map();
    for (const manifestPath of files.listFiles()) {
        if (!manifestPath.endsWith(`/${ROOT_MANIFEST_PATH}`) || manifestPath === ROOT_MANIFEST_PATH)
            continue;
        const directory = node_path_1.default.posix.dirname(manifestPath);
        let included;
        try {
            included = predicate.matches(directory);
        }
        catch (error) {
            return empty([{
                    kind: "parse-error",
                    filePath: resolved.sourceFile,
                    detail: error instanceof Error ? error.message : String(error),
                }]);
        }
        if (!included)
            continue;
        const text = readSnapshotText(files, manifestPath);
        if (text === undefined) {
            inputErrors.push({
                kind: "parse-error",
                filePath: manifestPath,
                detail: `${manifestPath} is present in the snapshot inventory but was not captured`,
            });
            continue;
        }
        let parsed;
        try {
            parsed = JSON.parse(text);
        }
        catch (error) {
            inputErrors.push({
                kind: "parse-error",
                filePath: manifestPath,
                detail: error instanceof Error ? error.message : String(error),
            });
            continue;
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            inputErrors.push({
                kind: "parse-error",
                filePath: manifestPath,
                detail: `${manifestPath} must contain a JSON object`,
            });
            continue;
        }
        const name = parsed.name;
        if (typeof name !== "string" || name.trim().length === 0)
            continue;
        grouped.set(name, [...(grouped.get(name) ?? []), directory]);
    }
    const members = new Map();
    const ambiguous = new Map();
    for (const [name, directories] of grouped) {
        if (directories.length === 1)
            members.set(name, directories[0]);
        else
            ambiguous.set(name, directories);
    }
    return { ambiguous, inputErrors, members };
};
exports.workspaceMembership = workspaceMembership;
/** Package names retain all matching directories so consumers can treat ambiguity explicitly. */
const workspacePackages = (files, matchGlob) => {
    const { ambiguous, members } = (0, exports.workspaceMembership)(files, matchGlob);
    const packages = new Map();
    for (const [name, directory] of members)
        packages.set(name, [directory]);
    for (const [name, directories] of ambiguous)
        packages.set(name, directories);
    return packages;
};
exports.workspacePackages = workspacePackages;
