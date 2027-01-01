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
exports.staticEntries = exports.lookupOptions = exports.candidateImports = exports.plainName = void 0;
exports.impliedFormat = impliedFormat;
exports.resolutionFor = resolutionFor;
/** Purpose: Plan captured module exceptions without re-entering the synchronous compiler channel. */
const node_path_1 = __importDefault(require("node:path"));
const ast = __importStar(require("typescript7/ast"));
const ast_1 = require("typescript7/ast");
const sync_1 = require("typescript7/sync");
const ts7_resolution_targets_1 = require("./ts7-resolution-targets");
const plainName = (name) => {
    const suffix = name.slice(1).search(/[?#]/u);
    return suffix < 0 ? name : name.slice(0, suffix + 1);
};
exports.plainName = plainName;
/**
 * Look for candidate spellings, including in template expressions, JSX and JSDoc.
 * Starting a scanner at each marker avoids needing parser state for the enclosing text.
 * A false positive cannot create an edge. Only final program usage nodes can do that.
 */
const candidateImports = (bytes) => {
    const result = new Map();
    const scanner = (0, ast_1.createScanner)(true);
    for (const [file, text] of bytes) {
        if (!/\.[cm]?[jt]sx?$/iu.test(file))
            continue;
        const directory = node_path_1.default.dirname(file);
        scanner.setText(text);
        for (const match of text.matchAll(/\b(?:import|from|require|module)\b/gu)) {
            scanner.resetTokenState(match.index + match[0].length);
            let token = scanner.scan();
            if (token === ast_1.SyntaxKind.OpenParenToken)
                token = scanner.scan();
            if (token !== ast_1.SyntaxKind.StringLiteral && token !== ast_1.SyntaxKind.NoSubstitutionTemplateLiteral)
                continue;
            if (scanner.isUnterminated())
                continue;
            const name = scanner.getTokenValue();
            if (!name || (!(0, ts7_resolution_targets_1.isBareSpecifier)(name) && name === (0, exports.plainName)(name)))
                continue;
            const names = result.get(directory) ?? new Set();
            names.add(name);
            result.set(directory, names);
        }
    }
    return result;
};
exports.candidateImports = candidateImports;
/**
 * A baseUrl is a last-choice path pattern. TS7 applies module mode, package imports
 * and suffix rules to its substitution. An existing pattern never retries baseUrl.
 */
const lookupOptions = (options, baseUrl, candidates) => {
    const paths = { ...options.paths };
    if (baseUrl !== undefined && !Object.hasOwn(paths, "*"))
        paths["*"] = [node_path_1.default.resolve(baseUrl, "*")];
    if (Object.keys(paths).length === 0)
        return options;
    // Preserve source order for patterns with equally long prefixes, including a trailing synthetic "*".
    const prefixes = new Set();
    const tied = Object.keys(paths).some((key) => {
        if (!key.includes("*"))
            return false;
        const prefix = key.slice(0, key.indexOf("*"));
        if (prefixes.has(prefix))
            return true;
        prefixes.add(prefix);
        return false;
    });
    if (tied) {
        const exact = new Map();
        for (const names of candidates.values()) {
            for (const name of names) {
                for (const key of new Set([name, (0, exports.plainName)(name)])) {
                    if (!(0, ts7_resolution_targets_1.isBareSpecifier)(key) || key.includes("*") || Object.hasOwn(paths, key))
                        continue;
                    const mapped = (0, ts7_resolution_targets_1.mappedPaths)(paths, key);
                    if (mapped)
                        exact.set(key, mapped.targets);
                }
            }
        }
        return { ...options, paths: { ...paths, ...Object.fromEntries(exact) } };
    }
    return { ...options, paths };
};
exports.lookupOptions = lookupOptions;
const modes = [sync_1.ModuleKind.None, sync_1.ModuleKind.CommonJS, sync_1.ModuleKind.ESNext];
const staticEntries = (candidates, prime, lookup) => {
    const requests = [];
    for (const [directory, names] of candidates) {
        for (const name of names) {
            for (const mode of modes)
                requests.push({ directory, name, mode });
        }
    }
    prime(requests);
    const entries = [];
    for (const { directory, name, mode } of requests) {
        const { resolved, override } = lookup(name, directory, mode);
        if (!override)
            continue;
        const result = resolved === undefined ? {} : {
            resolvedFileName: resolved.resolvedFileName, originalPath: resolved.originalPath, packageId: resolved.packageId,
        };
        entries.push({ containingDirectory: directory, moduleName: name, resolutionMode: mode, result });
    }
    return entries;
};
exports.staticEntries = staticEntries;
/** Excluded JS has no program metadata. Only captured manifests may supply its format. */
function impliedFormat(host, source) {
    if (host.sources.get(host.files.relative(source.fileName)) === source) {
        const mode = host.program.getSourceFileMetadata(source.fileName)?.impliedNodeFormat;
        if (mode === sync_1.ModuleKind.ESNext || mode === sync_1.ModuleKind.CommonJS)
            return mode;
    }
    if (/\.m[jt]s$/iu.test(source.fileName))
        return sync_1.ModuleKind.ESNext;
    if (/\.c[jt]s$/iu.test(source.fileName))
        return sync_1.ModuleKind.CommonJS;
    const file = host.files.relative(source.fileName);
    if (file === undefined)
        return sync_1.ModuleKind.None;
    for (let dir = node_path_1.default.posix.dirname(file);; dir = node_path_1.default.posix.dirname(dir)) {
        const text = host.files.text(node_path_1.default.posix.join(dir, "package.json"));
        if (text !== undefined)
            return (0, ts7_resolution_targets_1.manifestAt)(text)?.type === "module" ? sync_1.ModuleKind.ESNext : sync_1.ModuleKind.CommonJS;
        if (dir === ".")
            return sync_1.ModuleKind.CommonJS;
    }
}
function syntaxMode(host, literal) {
    const parent = literal.parent;
    if (ast.isExternalModuleReference(parent))
        return sync_1.ModuleKind.CommonJS;
    if (ast.isCallExpression(parent)) {
        return parent.expression.kind === ast_1.SyntaxKind.ImportKeyword ? sync_1.ModuleKind.ESNext : sync_1.ModuleKind.CommonJS;
    }
    const site = ast.isLiteralTypeNode(parent) ? parent.parent : parent;
    if (ast.isImportDeclaration(site) || ast.isExportDeclaration(site) || ast.isImportTypeNode(site)) {
        const mode = site.attributes?.attributes.find((item) => item.name.text === "resolution-mode")?.value;
        if (mode && ast.isStringLiteral(mode)) {
            if (mode.text === "require")
                return sync_1.ModuleKind.CommonJS;
            if (mode.text === "import")
                return sync_1.ModuleKind.ESNext;
        }
    }
    const kind = host.options.module;
    if (kind === sync_1.ModuleKind.CommonJS)
        return sync_1.ModuleKind.CommonJS;
    if (kind !== undefined && kind >= sync_1.ModuleKind.Node16 && kind <= sync_1.ModuleKind.NodeNext) {
        return impliedFormat(host, literal.getSourceFile());
    }
    return sync_1.ModuleKind.ESNext;
}
function resolutionFor(host, literal) {
    const source = literal.getSourceFile();
    const file = host.files.relative(source.fileName);
    if (file === undefined || host.syntaxFor(file) !== source)
        throw new Error("Module literal belongs to a different query session.");
    if (host.sources.get(file) === source)
        return host.resolutionOf(literal);
    return host.resolveFrom(file, literal.text, syntaxMode(host, literal));
}
