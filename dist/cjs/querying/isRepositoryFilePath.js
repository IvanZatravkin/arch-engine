"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isRepositoryFilePath = void 0;
/** Purpose: Share the repository-file query's dependency and Git-directory exclusions. */
const isRepositoryFilePath = (filePath) => !filePath.split("/").some((part) => part === ".git" || part === "node_modules");
exports.isRepositoryFilePath = isRepositoryFilePath;
