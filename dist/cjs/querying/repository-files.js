"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.repositoryFiles = exports.createRepositoryFileQuery = void 0;
/** Purpose: Expose consumer-selected repository file metrics without policy verdicts. */
const node_path_1 = __importDefault(require("node:path"));
const isRepositoryFilePath_1 = require("./isRepositoryFilePath");
const RepositoryFileMetrics_1 = require("./RepositoryFileMetrics");
const index_1 = require("./index");
const defaultExcludeDirectory = (directory) => !(0, isRepositoryFilePath_1.isRepositoryFilePath)(directory);
const isExcludedDirectoryPath = (directory, excludeDirectory = defaultExcludeDirectory, cache) => {
    if (directory === "" || directory === ".")
        return false;
    const known = cache?.get(directory);
    if (known !== undefined)
        return known;
    const result = isExcludedDirectoryPath(node_path_1.default.posix.dirname(directory), excludeDirectory, cache) ||
        excludeDirectory(directory);
    cache?.set(directory, result);
    return result;
};
/** Existing files in path order, skipping directories the consumer excludes. Followed symlinks appear under their link path. */
const repositoryFiles = (files, excludeDirectory = defaultExcludeDirectory) => {
    const excluded = new Map();
    return files.listFiles().filter((filePath) => !isExcludedDirectoryPath(node_path_1.default.posix.dirname(filePath), excludeDirectory, excluded));
};
exports.repositoryFiles = repositoryFiles;
const limitedPaths = (files) => new Set(files.provenance.limits
    .filter(({ reason }) => reason === "too-large" || reason === "over-budget")
    .map(({ path: limited }) => limited));
const createRepositoryFileQuery = (config) => {
    if (config.id.trim().length === 0)
        throw new Error("Repository file query id must be non-empty.");
    const captures = (filePath) => !isExcludedDirectoryPath(node_path_1.default.posix.dirname(filePath), config.excludeDirectory) && config.include(filePath);
    return {
        // A file the capture left out for size is already in `provenance.limits`; one never selected is a configuration error.
        collect: ({ files }) => repositoryFiles(files, config.excludeDirectory)
            .filter(config.include)
            .filter((filePath) => files.text(filePath) !== undefined || !limitedPaths(files).has(filePath))
            .map((filePath) => {
            const text = files.text(filePath);
            if (text === undefined)
                throw new Error(`Repository file was not captured: ${filePath}`);
            const metrics = new RepositoryFileMetrics_1.RepositoryFileMetrics(filePath);
            metrics.write(text);
            return metrics.fact;
        }),
        captures,
        key: (0, index_1.defineFactKey)(config.id),
    };
};
exports.createRepositoryFileQuery = createRepositoryFileQuery;
