"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.snapshotFileSystemHost = void 0;
/** Purpose: Give ts-morph a read-only file system backed by a snapshot, so a Project never reads the disk. */
const ts_morph_1 = require("ts-morph");
const readOnly = () => {
    throw new Error("A snapshot file system is read-only.");
};
// ts-morph does not export its FileNotFoundError class, so the error comes from an empty in-memory host.
const missingFileHost = new ts_morph_1.InMemoryFileSystemHost();
const throwFileNotFound = (file) => {
    missingFileHost.readFileSync(file);
    throw Object.assign(new Error(`File not found in snapshot: ${file}`), { code: "ENOENT" });
};
const snapshotFileSystemHost = (files) => ({
    copy: readOnly,
    copySync: readOnly,
    delete: readOnly,
    deleteSync: readOnly,
    directoryExists: async (directory) => files.directoryExists(directory),
    directoryExistsSync: (directory) => files.directoryExists(directory),
    fileExists: async (file) => files.fileExists(file),
    fileExistsSync: (file) => files.fileExists(file),
    getCurrentDirectory: () => files.root,
    glob: readOnly,
    globSync: readOnly,
    isCaseSensitive: () => true,
    mkdir: readOnly,
    mkdirSync: readOnly,
    move: readOnly,
    moveSync: readOnly,
    readDirSync: (directory) => files.readDirectory(directory).map(({ isDirectory, name }) => ({
        isDirectory, isFile: !isDirectory, isSymlink: false, name: `${directory.replace(/\/$/u, "")}/${name}`,
    })),
    readFile: async (file) => (0, exports.snapshotFileSystemHost)(files).readFileSync(file),
    readFileSync: (file) => {
        const text = files.readFile(file);
        // ts-morph's readFileIfExistsSync only swallows its own FileNotFoundError; that class also carries code "ENOENT".
        if (text === undefined)
            return throwFileNotFound(file);
        return text;
    },
    realpathSync: (file) => files.realpath(file),
    writeFile: readOnly,
    writeFileSync: readOnly,
});
exports.snapshotFileSystemHost = snapshotFileSystemHost;
