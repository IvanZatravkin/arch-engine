"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.dependencyInputs = void 0;
/** Purpose: Admit installed type inputs through the snapshot's dependency view only. */
const node_path_1 = __importDefault(require("node:path"));
const fs_1 = require("typescript7/fs");
const memo = (load) => {
    const entries = new Map();
    return (name) => {
        if (!entries.has(name))
            entries.set(name, load(name));
        return entries.get(name);
    };
};
const dependencyInputs = (files, captured, libraries, closed) => {
    const aliases = new Map();
    const materialized = new Map();
    const isPackagePath = (file) => file.split(node_path_1.default.sep).includes("node_modules");
    const logicalPath = (name) => {
        const normalized = node_path_1.default.resolve(name);
        if (captured.has(normalized) || libraries.has(normalized))
            return undefined;
        // Only a realpath observed through a package lookup can authorize a path in a separate store.
        for (let parent = normalized;; parent = node_path_1.default.dirname(parent)) {
            const alias = aliases.get(parent);
            if (alias !== undefined)
                return node_path_1.default.join(alias, node_path_1.default.relative(parent, normalized));
            if (parent === node_path_1.default.dirname(parent))
                break;
        }
        return isPackagePath(normalized) ? normalized : undefined;
    };
    const fileExists = memo((name) => files.fileExists(name));
    const directoryExists = memo((name) => files.directoryExists(name));
    const readFile = memo((name) => files.readFile(name));
    const entries = memo((name) => {
        const children = directoryExists(name) ? files.readDirectory(name) : [];
        return {
            files: children.filter((entry) => !entry.isDirectory).map((entry) => entry.name),
            directories: children.filter((entry) => entry.isDirectory).map((entry) => entry.name),
            symlinks: undefined,
        };
    });
    const realpath = memo((logical) => {
        const real = files.realpath(logical);
        if (real !== logical && (fileExists(logical) || directoryExists(logical))) {
            if (captured.has(real) || libraries.has(real))
                throw new Error(`Installed input conflicts with captured bytes: ${logical}`);
            aliases.set(real, logical);
            // The compiler may only request realpath for the entry file. Its imports still need the package directory.
            const parent = node_path_1.default.dirname(logical);
            if (fileExists(logical) && directoryExists(parent) && files.realpath(parent) === node_path_1.default.dirname(real)) {
                aliases.set(node_path_1.default.dirname(real), parent);
            }
        }
        return real;
    });
    const materialize = (name) => {
        const logical = logicalPath(name);
        if (!logical || !fileExists(logical) || readFile(logical) === undefined)
            return undefined;
        materialized.set(name, logical);
        return logical;
    };
    const callbacks = {
        ...closed,
        fileExists(name) {
            const logical = logicalPath(name);
            return logical ? fileExists(logical) : captured.has(name);
        },
        directoryExists(name) {
            const logical = logicalPath(name);
            return logical ? directoryExists(logical) : typeof closed.directoryExists === "function" && closed.directoryExists(name);
        },
        getAccessibleEntries(name) {
            const logical = logicalPath(name);
            if (logical)
                return entries(logical);
            return typeof closed.getAccessibleEntries === "function" ? closed.getAccessibleEntries(name) : closed.getAccessibleEntries;
        },
        readFile(name) {
            const logical = materialize(name);
            return logical ? readFile(logical) : captured.get(name);
        },
        realpath(name) {
            const logical = logicalPath(name);
            return logical ? realpath(logical) : fs_1.serverFS.identity;
        },
    };
    const pathOf = (name) => {
        const logical = materialized.get(name);
        if (logical === undefined)
            return undefined;
        // A dependency may be hoisted above the capture root. Do not publish its installation directory.
        const parts = logical.split(node_path_1.default.sep);
        return files.relative(logical) ?? parts.slice(parts.lastIndexOf("node_modules")).join("/");
    };
    return { callbacks, materialize, pathOf };
};
exports.dependencyInputs = dependencyInputs;
