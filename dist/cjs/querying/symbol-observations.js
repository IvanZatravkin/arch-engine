"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.installedPath = installedPath;
exports.externalPaths = externalPaths;
/** Purpose: Identify external symbol declarations without exposing the install layout. */
const node_path_1 = __importDefault(require("node:path"));
const ast = __importStar(require("typescript7/ast"));
const ts7_resolution_targets_1 = require("./ts7-resolution-targets");
const ts7_session_1 = require("./ts7-session");
function installedPath(session, source) {
    const logical = session.dependencyPathOf(source) ?? session.pathOf(source);
    if (!logical)
        return undefined;
    const segments = logical.split("/");
    const index = segments.lastIndexOf("node_modules");
    return index === -1 ? undefined : segments.slice(index + 1).join("/");
}
// undefined is an internal source, null is external without a trustworthy package path.
function externalPaths(session) {
    const { files, program } = (0, ts7_session_1.hostForSession)(session);
    const paths = new Map();
    function classify(source) {
        if (session.isLibrary(source))
            return `typescript/lib/${node_path_1.default.basename(source.fileName)}`;
        const installed = installedPath(session, source);
        if (installed)
            return installed;
        if (!program.isSourceFileFromExternalLibrary(source))
            return undefined;
        const relative = session.pathOf(source);
        if (!relative)
            return null;
        for (let directory = node_path_1.default.posix.dirname(relative);; directory = node_path_1.default.posix.dirname(directory)) {
            const text = files.text(node_path_1.default.posix.join(directory, "package.json"));
            if (text !== undefined) {
                const name = (0, ts7_resolution_targets_1.manifestAt)(text)?.name;
                return typeof name === "string" && name ? `${name}/${node_path_1.default.posix.relative(directory, relative)}` : null;
            }
            if (directory === ".")
                return null;
        }
    }
    return (node, file) => {
        const source = node.getSourceFile();
        if (!paths.has(source))
            paths.set(source, classify(source));
        const external = paths.get(source);
        if (external)
            return external;
        for (let current = node.parent; current && !ast.isSourceFile(current); current = current.parent) {
            if (!ast.isModuleDeclaration(current) || !ast.isStringLiteral(current.name))
                continue;
            const name = current.name.text;
            if (!name.startsWith(".") && !node_path_1.default.isAbsolute(name))
                return `${name}/${file}`;
        }
        return external;
    };
}
