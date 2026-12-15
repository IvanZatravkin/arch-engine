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
/** Existing files in path order, skipping directories the consumer excludes. Followed symlinks appear under their link path. */
const repositoryFiles = (files, excludeDirectory = (directory) => !(0, isRepositoryFilePath_1.isRepositoryFilePath)(directory)) => {
    const excluded = new Map();
    const isExcluded = (directory) => {
        if (directory === "" || directory === ".")
            return false;
        const known = excluded.get(directory);
        if (known !== undefined)
            return known;
        const result = isExcluded(node_path_1.default.posix.dirname(directory)) || excludeDirectory(directory);
        excluded.set(directory, result);
        return result;
    };
    return files.listFiles().filter((filePath) => !isExcluded(node_path_1.default.posix.dirname(filePath)));
};
exports.repositoryFiles = repositoryFiles;
const limitedPaths = (files) => new Set(files.provenance.limits
    .filter(({ reason }) => reason === "too-large" || reason === "over-budget")
    .map(({ path: limited }) => limited));
const createRepositoryFileQuery = (config) => {
    if (config.id.trim().length === 0)
        throw new Error("Repository file query id must be non-empty.");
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
        captures: config.include,
        key: (0, index_1.defineFactKey)(config.id),
    };
};
exports.createRepositoryFileQuery = createRepositoryFileQuery;
