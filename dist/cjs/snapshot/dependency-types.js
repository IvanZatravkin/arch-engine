"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.installedDependencyTypes = void 0;
/** Purpose: Offer installed package types to the compiler without capturing them: a read-only view of `node_modules`. */
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
/** Serves only paths with a `node_modules` segment; the realpath may leave it, as pnpm's store does. */
const installedDependencyTypes = () => ({
    directoryExists: (absolutePath) => node_fs_1.default.statSync(absolutePath, { throwIfNoEntry: false })?.isDirectory() ?? false,
    fileExists: (absolutePath) => node_fs_1.default.statSync(absolutePath, { throwIfNoEntry: false })?.isFile() ?? false,
    readDirectory: (absolutePath) => node_fs_1.default.readdirSync(absolutePath, { withFileTypes: true }).map((entry) => ({
        isDirectory: entry.isDirectory() || (entry.isSymbolicLink() && node_fs_1.default.statSync(node_path_1.default.join(absolutePath, entry.name), { throwIfNoEntry: false })?.isDirectory() === true),
        name: entry.name,
    })),
    readFile: (absolutePath) => node_fs_1.default.statSync(absolutePath, { throwIfNoEntry: false })?.isFile() ? node_fs_1.default.readFileSync(absolutePath, "utf8").replace(/^﻿/u, "") : undefined,
    realpath: (absolutePath) => node_fs_1.default.existsSync(absolutePath) ? node_fs_1.default.realpathSync(absolutePath) : absolutePath,
});
exports.installedDependencyTypes = installedDependencyTypes;
