"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SnapshotFileSystem = void 0;
/** Purpose: Serve one snapshot as a read-only file system; the only way providers see files. */
const node_path_1 = __importDefault(require("node:path"));
const snapshot_1 = require("./snapshot");
/** Files the compiler reads as code or data; it must never be told one exists that it cannot read. */
const compilerReadable = /\.(?:[cm]?[jt]sx?|json)$/iu;
/** `node_modules` is served only by the dependency view, so a pure snapshot run sees no installed package. */
const dependencyPath = /(?:^|\/)node_modules(?:\/|$)/u;
const slash = (value) => value.split(node_path_1.default.sep).join("/");
class SnapshotFileSystem {
    dependencies;
    present;
    children = new Map();
    snapshot;
    captureDigests;
    constructor(snapshot, dependencies) {
        this.dependencies = dependencies;
        const complete = "directories" in snapshot && snapshot.directories !== undefined ? snapshot : { ...snapshot, directories: [] };
        const evidence = snapshot.evidence;
        this.snapshot = evidence === undefined ? complete : Object.freeze((0, snapshot_1.withCapturedEvidence)(complete, evidence));
        if (evidence?.history !== undefined || evidence?.profile !== undefined) {
            this.captureDigests = Object.freeze((0, snapshot_1.evidenceIdentity)(this.snapshot.evidence));
        }
        this.present = new Set([
            ...Object.keys(snapshot.files),
            ...Object.keys(snapshot.links),
            ...snapshot.uncaptured.filter(({ kind }) => kind === "file").map(({ path: entry }) => entry),
        ]);
        for (const directory of this.snapshot.directories) {
            if (directory === "" || directory === ".")
                continue;
            this.children.set(directory, this.children.get(directory) ?? new Map());
            for (let child = directory; child !== "";) {
                const parent = node_path_1.default.posix.dirname(child) === "." ? "" : node_path_1.default.posix.dirname(child);
                this.children.set(parent, (this.children.get(parent) ?? new Map()).set(node_path_1.default.posix.basename(child), true));
                child = parent;
            }
        }
        for (const file of this.present) {
            for (let child = file, isDirectory = false; child !== "";) {
                const parent = node_path_1.default.posix.dirname(child) === "." ? "" : node_path_1.default.posix.dirname(child);
                this.children.set(parent, (this.children.get(parent) ?? new Map()).set(node_path_1.default.posix.basename(child), isDirectory));
                child = parent;
                isDirectory = true;
            }
        }
    }
    get root() {
        return this.snapshot.root;
    }
    get provenance() {
        const { fingerprint, label, revision, root, source } = this.snapshot;
        return {
            dependencyTypes: this.dependencies === undefined ? "off" : "installed",
            limits: (0, snapshot_1.snapshotLimits)(this.snapshot),
            snapshot: { fingerprint, label, revision, root, source,
                ...(this.captureDigests === undefined ? {} : { captureDigests: this.captureDigests }),
                ...(this.snapshot.evidence?.profile === undefined ? {} : { profileRevisionBinding: this.snapshot.evidence.profile.revisionBinding }),
            },
        };
    }
    /** Root-relative POSIX path, "" for the root, undefined outside it. */
    relative(absolutePath) {
        const relative = slash(node_path_1.default.relative(this.root, node_path_1.default.resolve(this.root, absolutePath)));
        return relative === ".." || relative.startsWith("../") || node_path_1.default.isAbsolute(relative) ? undefined : relative;
    }
    absolute(relativePath) {
        return node_path_1.default.posix.join(this.root, relativePath);
    }
    /** Existing files, captured or not, in path order. */
    listFiles() {
        return [...this.present].sort();
    }
    /** The captured text of a root-relative path, as the file system read it. */
    text(relativePath) {
        return this.snapshot.files[relativePath];
    }
    viaDependencies(absolutePath) {
        return dependencyPath.test(slash(node_path_1.default.resolve(this.root, absolutePath)));
    }
    fileExists(absolutePath) {
        if (this.viaDependencies(absolutePath))
            return this.dependencies?.fileExists(node_path_1.default.resolve(this.root, absolutePath)) ?? false;
        const relative = this.relative(absolutePath);
        return relative !== undefined && this.present.has(relative) && (this.text(relative) !== undefined || !compilerReadable.test(relative));
    }
    directoryExists(absolutePath) {
        if (this.viaDependencies(absolutePath))
            return this.dependencies?.directoryExists(node_path_1.default.resolve(this.root, absolutePath)) ?? false;
        const relative = this.relative(absolutePath);
        return relative !== undefined && (relative === "" || this.children.has(relative));
    }
    /** A file or directory exists. */
    exists(absolutePath) {
        return this.fileExists(absolutePath) || this.directoryExists(absolutePath);
    }
    readFile(absolutePath) {
        if (this.viaDependencies(absolutePath))
            return this.dependencies?.readFile(node_path_1.default.resolve(this.root, absolutePath));
        const relative = this.relative(absolutePath);
        return relative === undefined ? undefined : this.text(relative);
    }
    readDirectory(absolutePath) {
        if (this.viaDependencies(absolutePath))
            return this.dependencies?.readDirectory(node_path_1.default.resolve(this.root, absolutePath)) ?? [];
        const relative = this.relative(absolutePath);
        return [...this.children.get(relative ?? "")?.entries() ?? []].map(([name, isDirectory]) => ({ isDirectory, name }));
    }
    /** Followed symlinks resolve to their real file; everything else is its own real path. */
    realpath(absolutePath) {
        const resolved = node_path_1.default.resolve(this.root, absolutePath);
        if (this.viaDependencies(resolved))
            return this.dependencies?.realpath(resolved) ?? resolved;
        const relative = this.relative(resolved);
        const target = relative === undefined ? undefined : this.snapshot.links[relative];
        return target === undefined ? resolved : this.absolute(target);
    }
}
exports.SnapshotFileSystem = SnapshotFileSystem;
