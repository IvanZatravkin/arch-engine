"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.writeGuideAtomically = exports.checkUnsafeGuideTarget = exports.archLensRelative = exports.archLensFolder = void 0;
/** Purpose: Safe guide-file path checks and atomic writes for `arch-engine owners`. */
const node_crypto_1 = require("node:crypto");
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const archLensFolder = (filePath) => filePath === "ARCHLENS.md" ? "." : filePath.endsWith("/ARCHLENS.md") ? filePath.slice(0, -"/ARCHLENS.md".length) : undefined;
exports.archLensFolder = archLensFolder;
const archLensRelative = (folder) => folder === "." ? "ARCHLENS.md" : `${folder}/ARCHLENS.md`;
exports.archLensRelative = archLensRelative;
const resolveSafeFolderPath = (root, folder) => {
    const resolvedRoot = node_path_1.default.resolve(root);
    const target = node_path_1.default.resolve(resolvedRoot, folder, "ARCHLENS.md");
    if (target !== node_path_1.default.join(resolvedRoot, "ARCHLENS.md") && !target.startsWith(`${resolvedRoot}${node_path_1.default.sep}`)) {
        throw new Error(`Governed folder escapes root directory: ${folder}`);
    }
    return target;
};
const unsafeDirectorySegment = (resolvedRoot, folder) => {
    const dirParts = folder === "." ? [] : folder.split("/").filter((part) => part.length > 0 && part !== ".");
    let current = resolvedRoot;
    for (const part of dirParts) {
        current = node_path_1.default.join(current, part);
        const stat = node_fs_1.default.lstatSync(current, { throwIfNoEntry: false });
        if (stat === undefined)
            return undefined;
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
            return `Unsafe path segment ${node_path_1.default.relative(resolvedRoot, current)}: refusing to follow symlink or non-directory.`;
        }
    }
    return undefined;
};
const checkUnsafeGuideTarget = (root, folder, relative, snapshot) => {
    const skipped = snapshot.uncaptured.find((entry) => entry.path === relative || relative.startsWith(`${entry.path}/`));
    if (skipped !== undefined)
        return `${relative} was skipped by capture (${skipped.reason}); refusing to treat it as absent or clean.`;
    if (root === undefined)
        return undefined;
    let target;
    try {
        target = resolveSafeFolderPath(root, folder);
    }
    catch (error) {
        return error.message;
    }
    const segError = unsafeDirectorySegment(node_path_1.default.resolve(root), folder);
    if (segError !== undefined)
        return segError;
    const targetStat = node_fs_1.default.lstatSync(target, { throwIfNoEntry: false });
    if (targetStat !== undefined) {
        if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
            return `Unsafe target ${relative}: refusing to replace symlink or non-regular file.`;
        }
        if (targetStat.nlink > 1) {
            return `Unsafe target ${relative}: refusing to replace hard-linked file (nlink=${String(targetStat.nlink)}).`;
        }
        if (snapshot.files[relative] === undefined) {
            return `Existing file ${relative} was not read during capture; refusing to replace it.`;
        }
    }
    return undefined;
};
exports.checkUnsafeGuideTarget = checkUnsafeGuideTarget;
const verifyTargetUnchanged = (target, relative, expected) => {
    if (expected === undefined) {
        if (node_fs_1.default.lstatSync(target, { throwIfNoEntry: false }) !== undefined) {
            throw new Error(`Unsafe target ${relative}: file appeared during collection; refusing to overwrite.`);
        }
        return 0o644;
    }
    const fd = node_fs_1.default.openSync(target, node_fs_1.default.constants.O_RDONLY | node_fs_1.default.constants.O_NOFOLLOW | (node_fs_1.default.constants.O_NONBLOCK ?? 0));
    try {
        const stat = node_fs_1.default.fstatSync(fd);
        if (!stat.isFile())
            throw new Error(`Unsafe target ${relative}: refusing to replace non-regular file.`);
        if (stat.nlink > 1)
            throw new Error(`Unsafe target ${relative}: refusing to replace hard-linked file (nlink=${String(stat.nlink)}).`);
        if (!node_fs_1.default.readFileSync(fd).equals(Buffer.from(expected, "utf8"))) {
            throw new Error(`Target ${relative} changed during collection; refusing to overwrite concurrent edits.`);
        }
        return stat.mode & 0o777;
    }
    finally {
        node_fs_1.default.closeSync(fd);
    }
};
const writeGuideAtomically = (root, folder, relative, expected, next) => {
    const resolvedRoot = node_path_1.default.resolve(root);
    const target = resolveSafeFolderPath(root, folder);
    const segError = unsafeDirectorySegment(resolvedRoot, folder);
    if (segError !== undefined)
        throw new Error(segError);
    const mode = verifyTargetUnchanged(target, relative, expected);
    const dir = node_path_1.default.dirname(target);
    node_fs_1.default.mkdirSync(dir, { recursive: true });
    const afterMkdirError = unsafeDirectorySegment(resolvedRoot, folder);
    if (afterMkdirError !== undefined)
        throw new Error(afterMkdirError);
    const temp = node_path_1.default.join(dir, `.${node_path_1.default.basename(target)}.${String(process.pid)}.${(0, node_crypto_1.randomBytes)(6).toString("hex")}.tmp`);
    const flags = node_fs_1.default.constants.O_WRONLY | node_fs_1.default.constants.O_CREAT | node_fs_1.default.constants.O_EXCL | node_fs_1.default.constants.O_NOFOLLOW;
    const fd = node_fs_1.default.openSync(temp, flags, mode);
    let closed = false;
    let renamed = false;
    try {
        node_fs_1.default.writeFileSync(fd, next, "utf8");
        node_fs_1.default.closeSync(fd);
        closed = true;
        const preRenameError = unsafeDirectorySegment(resolvedRoot, folder);
        if (preRenameError !== undefined)
            throw new Error(preRenameError);
        verifyTargetUnchanged(target, relative, expected);
        node_fs_1.default.renameSync(temp, target);
        renamed = true;
    }
    finally {
        if (!closed)
            node_fs_1.default.closeSync(fd);
        if (!renamed)
            node_fs_1.default.unlinkSync(temp);
    }
};
exports.writeGuideAtomically = writeGuideAtomically;
