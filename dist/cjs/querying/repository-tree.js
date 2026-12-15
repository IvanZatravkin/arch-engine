"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createRepositoryTreeQuery = void 0;
/** Purpose: Expose language-neutral directory shape for consumer-selected repository files. */
const node_path_1 = __importDefault(require("node:path"));
const index_1 = require("./index");
const repository_files_1 = require("./repository-files");
const stateFor = (states, directoryPath) => {
    const state = states.get(directoryPath) ?? {
        childDirectories: new Set(),
        directSelectedFiles: new Set(),
        selectedFiles: new Set(),
    };
    states.set(directoryPath, state);
    return state;
};
const normalizeRoot = (sourceRoot) => sourceRoot.split(node_path_1.default.sep).join(node_path_1.default.posix.sep).replace(/\/$/u, "") || ".";
const isWithin = (filePath, sourceRoot) => sourceRoot === "." || filePath === sourceRoot || filePath.startsWith(`${sourceRoot}/`);
const collectDirectories = (files, sourceRoots, config) => {
    if (sourceRoots.length === 0 || sourceRoots.some((root) => root.trim().length === 0)) {
        throw new Error("Repository-tree query requires non-empty source roots.");
    }
    const roots = sourceRoots.map(normalizeRoot);
    for (const sourceRoot of roots) {
        if (!files.directoryExists(node_path_1.default.resolve(files.root, sourceRoot))) {
            throw new Error(`Repository-tree source root is not a directory: ${sourceRoot}`);
        }
    }
    const states = new Map();
    for (const sourceRoot of roots)
        stateFor(states, sourceRoot);
    for (const filePath of (0, repository_files_1.repositoryFiles)(files, config.excludeDirectory).filter(config.include)) {
        const sourceRoot = roots.filter((root) => isWithin(filePath, root))
            .sort((left, right) => right.length - left.length)[0];
        if (sourceRoot === undefined)
            continue;
        let directory = node_path_1.default.posix.dirname(filePath);
        stateFor(states, directory).directSelectedFiles.add(filePath);
        while (true) {
            stateFor(states, directory).selectedFiles.add(filePath);
            if (directory === sourceRoot)
                break;
            const parent = node_path_1.default.posix.dirname(directory);
            stateFor(states, parent).childDirectories.add(directory);
            directory = parent;
        }
    }
    return [...states.entries()].map(([directoryPath, state]) => ({
        childDirectories: [...state.childDirectories].sort(),
        directSelectedFiles: [...state.directSelectedFiles].sort(),
        directoryPath,
        selectedFiles: [...state.selectedFiles].sort(),
    })).sort((left, right) => left.directoryPath.localeCompare(right.directoryPath));
};
const createRepositoryTreeQuery = (config) => {
    if (config.id.trim().length === 0)
        throw new Error("Repository-tree query id must be non-empty.");
    return {
        collect: ({ files, sourceRoots }) => collectDirectories(files, sourceRoots, config),
        key: (0, index_1.defineFactKey)(config.id),
    };
};
exports.createRepositoryTreeQuery = createRepositoryTreeQuery;
