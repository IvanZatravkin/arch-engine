"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.captureDirectoryFileSystem = exports.captureDirectory = void 0;
/** Purpose: Capture a directory tree once, read-only, following only safe in-root file symlinks. */
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const capture_1 = require("./capture");
const filesystem_1 = require("./filesystem");
const snapshot_1 = require("./snapshot");
const relativeOf = (root, absolutePath) => node_path_1.default.relative(root, absolutePath).split(node_path_1.default.sep).join("/");
/** A dangling symlink is an observation, not a failure: the walk lists what is there. */
const realTarget = (absolutePath) => {
    try {
        return node_fs_1.default.realpathSync(absolutePath);
    }
    catch {
        return undefined;
    }
};
/** Reject symlinks whose link hops traverse an excluded directory even if the canonical target is a literal file outside it. */
const crossesExcludedOrEscapes = (root, startAbsolute, startRelative) => {
    let currentAbsolute = startAbsolute;
    let currentRelative = startRelative;
    const seen = new Set();
    while (!seen.has(currentAbsolute)) {
        seen.add(currentAbsolute);
        let raw;
        try {
            if (!node_fs_1.default.lstatSync(currentAbsolute).isSymbolicLink())
                return false;
            raw = node_fs_1.default.readlinkSync(currentAbsolute);
        }
        catch {
            return true;
        }
        const normalized = raw.split(node_path_1.default.sep).join("/");
        const nextRelative = node_path_1.default.posix.isAbsolute(normalized)
            ? relativeOf(root, normalized)
            : node_path_1.default.posix.normalize(node_path_1.default.posix.join(node_path_1.default.posix.dirname(currentRelative), normalized));
        if ((0, capture_1.excludedDirectory)(nextRelative) !== undefined)
            return true;
        if (nextRelative === ".." || nextRelative.startsWith("../"))
            return !node_path_1.default.posix.isAbsolute(normalized);
        currentRelative = nextRelative;
        currentAbsolute = node_path_1.default.join(root, nextRelative);
    }
    return true;
};
const captureDirectory = (directory, label, options = {}) => {
    const root = node_fs_1.default.realpathSync(directory).split(node_path_1.default.sep).join("/");
    const found = [];
    const admitted = new Set();
    const candidates = [];
    const directories = [];
    const links = Object.create(null);
    const uncaptured = [];
    const skipLink = (relative) => {
        if (options.strict)
            throw new Error(`Snapshot limit (symlink-not-followed): ${relative}`);
        uncaptured.push({ kind: "symlink", path: relative, reason: "symlink-not-followed" });
    };
    const visit = (current) => {
        for (const entry of node_fs_1.default.readdirSync(current, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
            const absolutePath = node_path_1.default.join(current, entry.name);
            const relative = relativeOf(root, absolutePath);
            if ((0, capture_1.excludedDirectory)(relative) === relative) {
                uncaptured.push({ kind: "directory", path: relative, reason: "dependency-or-vcs-directory" });
                continue;
            }
            if (entry.isDirectory()) {
                // A directory with its own `.git` is another repository, such as a worktree: not part of this revision.
                if (node_fs_1.default.existsSync(node_path_1.default.join(absolutePath, ".git")))
                    uncaptured.push({ kind: "directory", path: relative, reason: "nested-repository" });
                else {
                    directories.push(relative);
                    visit(absolutePath);
                }
                continue;
            }
            if (entry.isSymbolicLink()) {
                const tier = (0, capture_1.captureTier)(relative, options);
                if (tier === 3) {
                    uncaptured.push({ kind: "symlink", path: relative, reason: "not-selected" });
                    continue;
                }
                const target = crossesExcludedOrEscapes(root, absolutePath, relative) ? undefined : realTarget(absolutePath);
                const targetRelative = target === undefined ? undefined : relativeOf(root, target);
                if (target === undefined || targetRelative === undefined || targetRelative === ".." || targetRelative.startsWith("../") ||
                    (0, capture_1.excludedDirectory)(targetRelative) !== undefined || !node_fs_1.default.statSync(target).isFile()) {
                    skipLink(relative);
                    continue;
                }
                candidates.push({ path: relative, target, targetRelative, tier });
                continue;
            }
            if (!entry.isFile())
                continue;
            admitted.add(relative);
            const size = node_fs_1.default.statSync(absolutePath).size;
            const tier = (0, capture_1.captureTier)(relative, options);
            if (tier === 3)
                uncaptured.push({ kind: "file", path: relative, reason: "not-selected", size });
            else
                found.push({ path: relative, size, source: absolutePath, tier });
        }
    };
    visit(root);
    for (const { path: relative, target, targetRelative, tier } of candidates) {
        if (!admitted.has(targetRelative)) {
            skipLink(relative);
            continue;
        }
        links[relative] = targetRelative;
        found.push({ path: relative, size: node_fs_1.default.statSync(target).size, source: target, tier });
    }
    const plan = (0, capture_1.planCapture)(found, options);
    const files = Object.create(null);
    for (const { path: relative, source } of found.sort((left, right) => left.path.localeCompare(right.path))) {
        if (plan.read.has(relative))
            files[relative] = node_fs_1.default.readFileSync(source, "utf8");
    }
    for (const entry of plan.skipped)
        uncaptured.push(entry);
    return (0, snapshot_1.createSnapshot)({ directories, files, label, links, root, source: "directory", uncaptured });
};
exports.captureDirectory = captureDirectory;
/** Capture a directory and expose its immutable contents through the query file-system interface in one call. */
const captureDirectoryFileSystem = (directory, label, options = {}) => new filesystem_1.SnapshotFileSystem((0, exports.captureDirectory)(directory, label, options));
exports.captureDirectoryFileSystem = captureDirectoryFileSystem;
