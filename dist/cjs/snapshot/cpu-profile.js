"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.captureCpuProfile = void 0;
/** Inert CPU-profile evidence attached to a captured source revision. */
const node_crypto_1 = require("node:crypto");
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const MAX_BYTES = 64 * 1024 * 1024;
const decode = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const text = (value) => typeof value === "string" && value.trim() !== "";
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const captureCpuProfile = (input) => {
    let remaining = MAX_BYTES;
    const read = (file, expected) => {
        const fd = node_fs_1.default.openSync(file, node_fs_1.default.constants.O_RDONLY | node_fs_1.default.constants.O_NONBLOCK | node_fs_1.default.constants.O_NOFOLLOW);
        try {
            const { size, mode } = node_fs_1.default.fstatSync(fd);
            if ((mode & node_fs_1.default.constants.S_IFMT) !== node_fs_1.default.constants.S_IFREG || size > remaining) {
                throw new Error(`CPU capture requires bounded regular files: ${file}`);
            }
            const bytes = Buffer.alloc(size + 1);
            let length = 0;
            while (length < bytes.length) {
                const count = node_fs_1.default.readSync(fd, bytes, length, bytes.length - length, null);
                if (count === 0)
                    break;
                length += count;
            }
            if (length !== size)
                throw new Error(`CPU capture file changed while reading: ${file}`);
            remaining -= size;
            const data = bytes.subarray(0, length);
            if (expected !== undefined && (0, node_crypto_1.createHash)("sha256").update(data).digest("hex") !== expected) {
                throw new Error(`CPU capture SHA-256 mismatch: ${file}`);
            }
            return decode.decode(data);
        }
        finally {
            node_fs_1.default.closeSync(fd);
        }
    };
    if ("profile" in input) {
        if (!text(input.revision))
            throw new Error("A bare CPU profile needs an explicit source revision.");
        const { sourceRoot } = input;
        if (sourceRoot !== undefined && !text(sourceRoot))
            throw new Error("CPU profile sourceRoot must be a directory path.");
        return { revision: input.revision, revisionBinding: "asserted", profile: read(node_fs_1.default.realpathSync(input.profile)),
            sourceRoot: sourceRoot === undefined || node_path_1.default.win32.isAbsolute(sourceRoot) ? sourceRoot : node_path_1.default.resolve(sourceRoot), maps: [] };
    }
    const manifest = node_fs_1.default.realpathSync(input.manifest);
    const root = node_path_1.default.dirname(manifest);
    const data = JSON.parse(read(manifest));
    if (!record(data) || (data.schemaVersion !== undefined && data.schemaVersion !== 1) || !text(data.cpuProfilePath) ||
        (data.revision !== undefined && !text(data.revision)) || (data.sourceRoot !== undefined && !text(data.sourceRoot)) ||
        (data.bundles !== undefined && !Array.isArray(data.bundles)))
        throw new Error("Invalid CPU capture manifest.");
    const revision = data.revision ?? input.revision;
    if (!text(revision))
        throw new Error("CPU capture manifest needs a source revision or an explicit assertion.");
    const readSidecar = (file, expected) => {
        if (node_path_1.default.isAbsolute(file) || file.split(/[/\\\\]/u).includes(".."))
            throw new Error(`CPU capture sidecar escapes its manifest: ${file}`);
        const resolved = node_fs_1.default.realpathSync(node_path_1.default.resolve(root, file));
        const relative = node_path_1.default.relative(root, resolved);
        if (relative === ".." || relative.startsWith(`..${node_path_1.default.sep}`) || node_path_1.default.isAbsolute(relative)) {
            throw new Error(`CPU capture sidecar escapes its manifest: ${file}`);
        }
        if (expected !== undefined && (typeof expected !== "string" || !/^[0-9a-f]{64}$/u.test(expected))) {
            throw new Error(`Invalid CPU capture SHA-256: ${file}`);
        }
        return read(resolved, expected);
    };
    const profile = readSidecar(data.cpuProfilePath, data.cpuProfileSha256);
    const maps = (data.bundles ?? []).map((bundle) => {
        if (!record(bundle) || !text(bundle.bundlePath) || (bundle.sourceMapPath !== undefined && !text(bundle.sourceMapPath))) {
            throw new Error("Invalid CPU capture bundle.");
        }
        if (bundle.sourceMapPath === undefined)
            return { script: bundle.bundlePath };
        try {
            return { script: bundle.bundlePath, text: readSidecar(bundle.sourceMapPath, bundle.sourceMapSha256) };
        }
        catch (error) {
            if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT")
                throw error;
            return { script: bundle.bundlePath };
        }
    });
    return { revision, revisionBinding: data.revision === undefined ? "asserted" : "manifest", profile, sourceRoot: data.sourceRoot, maps };
};
exports.captureCpuProfile = captureCpuProfile;
