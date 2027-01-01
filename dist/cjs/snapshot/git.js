"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.captureGit = exports.runGitCapture = void 0;
/** Purpose: Capture one revision from Git objects: no checkout, no hooks, no network. */
const node_child_process_1 = require("node:child_process");
const node_path_1 = __importDefault(require("node:path"));
const capture_1 = require("./capture");
const snapshot_1 = require("./snapshot");
const runGitCapture = (repository, args, options = {}) => (0, node_child_process_1.execFileSync)("git", [
    "-c", "core.fsmonitor=false",
    "-c", "core.hooksPath=/dev/null",
    "-c", "gc.auto=0",
    "-c", "maintenance.auto=false",
    "-C", repository,
    ...args,
], {
    encoding: undefined,
    env: {
        ...process.env,
        GIT_ALLOW_PROTOCOL: "",
        GIT_NO_LAZY_FETCH: "1",
        GIT_NO_REPLACE_OBJECTS: "1",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_TERMINAL_PROMPT: "0",
    },
    input: options.input,
    maxBuffer: options.maxBuffer ?? 1024 * 1024 * 1024,
    timeout: options.timeout ?? 120_000,
});
exports.runGitCapture = runGitCapture;
const git = (repository, args, input) => (0, exports.runGitCapture)(repository, args, { input });
const readBlobs = (repository, entries) => {
    const texts = new Map();
    if (entries.length === 0)
        return texts;
    const output = git(repository, ["cat-file", "--batch"], `${entries.map(({ oid }) => oid).join("\n")}\n`);
    let position = 0;
    for (const entry of entries) {
        const end = output.indexOf(10, position);
        const [oid, type, size] = output.subarray(position, end).toString().split(" ");
        if (oid !== entry.oid || type !== "blob" || Number(size) !== entry.size)
            throw new Error(`Unexpected Git object for ${entry.path}`);
        position = end + 1;
        texts.set(entry.path, output.subarray(position, position + entry.size).toString("utf8"));
        position += entry.size + 1;
    }
    return texts;
};
const captureGit = (repository, revision, options = {}) => {
    if (revision.startsWith("-") || /[\0-\x1f]/u.test(revision))
        throw new Error("Invalid Git revision");
    const commit = git(repository, ["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`]).toString().trim();
    const entries = git(repository, ["ls-tree", "-r", "-z", "-l", commit]).toString().split("\0").filter(Boolean).map((record) => {
        const tab = record.indexOf("\t");
        const [mode, type, oid, size] = record.slice(0, tab).trim().split(/\s+/u);
        return { mode, oid, path: record.slice(tab + 1), size: Number(size), type };
    });
    if (entries.some(({ size, type }) => type === "blob" && !Number.isFinite(size))) {
        throw new Error("A Git blob is missing locally. Fetch required objects yourself; automatic fetching is disabled.");
    }
    const uncaptured = [];
    const excluded = new Set();
    const regular = new Map();
    const candidates = [];
    const symlinks = [];
    for (const entry of entries) {
        const directory = (0, capture_1.excludedDirectory)(entry.path);
        if (directory !== undefined) {
            if (!excluded.has(directory))
                uncaptured.push({ kind: "directory", path: directory, reason: "dependency-or-vcs-directory" });
            excluded.add(directory);
        }
        else if (entry.mode === "160000")
            uncaptured.push({ kind: "directory", path: entry.path, reason: "nested-repository" });
        else if (entry.type !== "blob")
            uncaptured.push({ kind: "directory", path: entry.path, reason: "not-selected" });
        else if (entry.mode === "120000") {
            const tier = (0, capture_1.captureTier)(entry.path, options);
            if (tier === 3)
                uncaptured.push({ kind: "symlink", path: entry.path, reason: "not-selected" });
            else
                symlinks.push({ entry, tier });
        }
        else {
            regular.set(entry.path, entry);
            const tier = (0, capture_1.captureTier)(entry.path, options);
            if (tier === 3)
                uncaptured.push({ kind: "file", path: entry.path, reason: "not-selected", size: entry.size });
            else
                candidates.push({ ...entry, tier });
        }
    }
    const links = Object.create(null);
    const linkTexts = readBlobs(repository, symlinks.map(({ entry }) => entry));
    for (const { entry, tier } of symlinks) {
        const linkTarget = linkTexts.get(entry.path) ?? "";
        const target = node_path_1.default.posix.join(node_path_1.default.posix.dirname(entry.path), linkTarget);
        if (target === ".." || target.startsWith("../") || node_path_1.default.posix.isAbsolute(linkTarget) || !regular.has(target)) {
            if (options.strict)
                throw new Error(`Snapshot limit (symlink-not-followed): ${entry.path}`);
            uncaptured.push({ kind: "symlink", path: entry.path, reason: "symlink-not-followed" });
        }
        else {
            links[entry.path] = target;
            candidates.push({ ...regular.get(target), path: entry.path, tier });
        }
    }
    candidates.sort((left, right) => left.path.localeCompare(right.path));
    const plan = (0, capture_1.planCapture)(candidates.map(({ path: entry, size, tier }) => ({ path: entry, size, tier })), options);
    for (const entry of plan.skipped)
        uncaptured.push(entry);
    const selected = candidates.filter(({ path: entry }) => plan.read.has(entry));
    const files = Object.create(null);
    for (const [filePath, text] of readBlobs(repository, selected))
        files[filePath] = text;
    return (0, snapshot_1.createSnapshot)({ files, label: revision, links, revision: commit, source: "git", uncaptured });
};
exports.captureGit = captureGit;
