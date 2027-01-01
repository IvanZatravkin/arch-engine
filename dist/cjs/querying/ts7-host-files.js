"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.libraryRoots = exports.closedFileSystem = exports.capturedBytes = void 0;
/** Purpose: Close both compiler and configuration reads over the same selected snapshot. */
const node_path_1 = __importDefault(require("node:path"));
const fs_1 = require("typescript7/fs");
const sync_1 = require("typescript7/sync");
const capturedBytes = ({ files, supportPaths, declarationPaths, sourceModules }, libraries) => {
    const bytes = new Map();
    const explicit = new Set([...supportPaths, ...declarationPaths, ...sourceModules.map(({ filePath }) => filePath)]
        .map((file) => node_path_1.default.resolve(files.root, file)));
    const installed = files.provenance.dependencyTypes === "installed";
    for (const file of files.listFiles()) {
        const absolute = node_path_1.default.resolve(files.root, file);
        if (files.relative(absolute) !== file)
            continue;
        if (libraries.has(absolute))
            throw new Error(`Captured file conflicts with a pinned TypeScript library: ${file}`);
        if (!installed && file.split("/").includes("node_modules") && !explicit.has(absolute))
            continue;
        // text() reads captured bytes. readFile() can delegate to the installed dependency view.
        const link = files.snapshot.links[file];
        const text = files.text(file) ?? (link === undefined ? undefined : files.text(link));
        if (text !== undefined)
            bytes.set(absolute, text.replace(/^\uFEFF/u, ""));
    }
    return bytes;
};
exports.capturedBytes = capturedBytes;
const emptyEntries = () => ({ directories: [], files: [], symlinks: undefined });
/** Config parsing is an API operation outside a program snapshot and needs its own closed host. */
const closedFileSystem = (bytes) => {
    const directories = new Map();
    for (const file of bytes.keys()) {
        let child = file;
        for (;;) {
            const parent = node_path_1.default.dirname(child);
            if (child === parent)
                break;
            const entries = directories.get(parent);
            const listing = entries ?? emptyEntries();
            (child === file ? listing.files : listing.directories).push(node_path_1.default.basename(child));
            if (entries !== undefined)
                break;
            directories.set(parent, listing);
            child = parent;
        }
    }
    return {
        directoryExists: (directory) => directories.has(directory),
        fileExists: (file) => bytes.has(file),
        getAccessibleEntries: (directory) => directories.get(directory) ?? emptyEntries(),
        readFile: (file) => bytes.get(file),
        realpath: fs_1.serverFS.identity,
        stat: fs_1.serverFS.fakeStat,
        writeFile: fs_1.serverFS.error,
        removeFile: fs_1.serverFS.error,
    };
};
exports.closedFileSystem = closedFileSystem;
const targetLibrary = (target) => {
    if (target === sync_1.ScriptTarget.ES2015)
        return "lib.es6.d.ts";
    if (target === sync_1.ScriptTarget.ESNext)
        return "lib.esnext.full.d.ts";
    if (target >= sync_1.ScriptTarget.ES2016 && target <= sync_1.ScriptTarget.ES2026) {
        return `lib.es${2016 + target - sync_1.ScriptTarget.ES2016}.full.d.ts`;
    }
    return "lib.d.ts";
};
/** noLib prevents implicit OS library reads. Include the pinned transitive references as explicit roots. */
const libraryRoots = (options, libraries, defaultLibPath) => {
    if (options.noLib)
        return [];
    const directory = node_path_1.default.dirname(defaultLibPath);
    const selected = new Set();
    const append = (name) => {
        const normalized = name.toLowerCase();
        const file = node_path_1.default.join(directory, normalized.endsWith(".d.ts") ? normalized : `lib.${normalized}.d.ts`);
        if (selected.has(file))
            return;
        const text = libraries.get(file);
        if (text === undefined)
            throw new Error(`Unavailable pinned TypeScript library: ${name}`);
        selected.add(file);
        for (const match of text.matchAll(/^\/\/\/\s*<reference\s+lib=["']([^"']+)["']/gmu))
            append(match[1]);
    };
    for (const name of options.lib ?? [targetLibrary(options.target ?? sync_1.ScriptTarget.ESNext)])
        append(name);
    return [...selected];
};
exports.libraryRoots = libraryRoots;
