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
exports.packageSurfaceExtension = exports.createPackageSurfaceQuery = exports.packageSurfaceFactsKey = void 0;
/** Purpose: Collect captured TypeScript package-entry and exported-symbol facts. */
const node_path_1 = __importDefault(require("node:path"));
const ts = __importStar(require("typescript7/ast"));
const ts7_session_1 = require("../ts7-session");
const bindings_1 = require("./bindings");
const extensions_1 = require("../../engine/extensions");
const support_sources_1 = require("./support-sources");
const normalise_1 = require("./normalise");
const exports_1 = require("./exports");
const export_resolution_1 = require("./export-resolution");
exports.packageSurfaceFactsKey = { id: "package-surface" };
const relative = (value) => value.replaceAll("\\", "/");
const positionOf = (source, node) => {
    const { character, line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    const end = source.getLineAndCharacterOfPosition(node.getEnd());
    return { column: character + 1, endColumn: end.character + 1, endLine: end.line + 1, line: line + 1 };
};
const propertyOf = (node, name) => ts.isObjectLiteralExpression(node)
    ? node.properties.find((item) => ts.isPropertyAssignment(item) &&
        ts.isStringLiteralLikeNode(item.name) && item.name.text === name)
    : undefined;
const stringOf = (node) => node !== undefined && ts.isStringLiteralLikeNode(node) ? node.text : undefined;
const dataExtensions = new Set([".css", ".gif", ".jpeg", ".jpg", ".json", ".less", ".otf", ".png", ".scss", ".svg", ".ttf", ".wasm", ".webp", ".woff", ".woff2"]);
const isDataTarget = (target) => dataExtensions.has(node_path_1.default.posix.extname(target).toLowerCase());
const omittedCandidate = (candidate, omitted) => {
    const omittedPath = node_path_1.default.posix.normalize(relative(omitted.path)).replace(/\/$/u, "");
    return omitted.kind === "directory"
        ? candidate === omittedPath || candidate.startsWith(`${omittedPath}/`)
        : candidate === omittedPath;
};
const makeEntry = (context, source, manifest, authoredRoot, field, subpath, conditionPath, targetNode, target, arrayOrdinals) => {
    const location = positionOf(source, targetNode);
    if (target === undefined)
        return { ...location, arrayOrdinals, conditionPath, field, module: undefined, state: "blocked", subpath, target };
    if (target.includes("*") || subpath.includes("*"))
        return { ...location, arrayOrdinals, conditionPath, field, module: undefined, state: "pattern", subpath, target };
    if (/^(?:[A-Za-z]:[\\/]|\\\\|\/)/u.test(target))
        return { ...location, arrayOrdinals, conditionPath, field, module: undefined, state: "escape", subpath, target };
    const normalized = node_path_1.default.posix.normalize(target.replaceAll("\\", "/").replace(/^\.\//u, ""));
    if (normalized === ".." || normalized.startsWith("../"))
        return { ...location, arrayOrdinals, conditionPath, field, module: undefined, state: "escape", subpath, target };
    const packageRoot = node_path_1.default.posix.dirname(manifest) === "." ? "" : node_path_1.default.posix.dirname(manifest);
    const authored = node_path_1.default.posix.normalize(node_path_1.default.posix.join(packageRoot, authoredRoot, normalized));
    const stem = authored.replace(/(?:\.d)?\.[cm]?[jt]sx?$/u, "");
    const host = (0, ts7_session_1.hostForSession)((0, ts7_session_1.requireQuerySession)(context));
    const candidates = [stem, `${stem}/index`].flatMap((base) => [".ts", ".tsx", ".mts", ".cts", ".d.ts", ".d.mts", ".d.cts", ".js", ".jsx", ".mjs", ".cjs"]
        .map((extension) => `${base}${extension}`));
    const selectedIndex = candidates.findIndex((candidate) => host.syntaxFor(candidate) !== undefined);
    const omittedIndex = candidates.findIndex((candidate) => context.files.provenance.limits.some((limit) => omittedCandidate(candidate, limit)));
    if (omittedIndex !== -1 && (selectedIndex === -1 || omittedIndex <= selectedIndex))
        return { ...location, arrayOrdinals, conditionPath, field, module: undefined, state: "unknown", subpath, target };
    const selected = selectedIndex === -1 ? undefined : candidates[selectedIndex];
    if (selected !== undefined)
        return { ...location, arrayOrdinals, conditionPath, field, module: selected, state: /\.[cm]?jsx?$/u.test(selected) ? "javascript-only" : "resolved", subpath, target };
    const omitted = omittedIndex !== -1;
    return { ...location, arrayOrdinals, conditionPath, field, module: undefined, state: omitted ? "unknown" : "missing", subpath, target };
};
const addTargets = (context, manifest, authoredRoot, source, value, field, subpath, conditionPath, entries, arrayOrdinals = []) => {
    if (value.kind === ts.SyntaxKind.NullKeyword) {
        entries.push(makeEntry(context, source, manifest, authoredRoot, field, subpath, conditionPath, value, undefined, arrayOrdinals));
    }
    else if (ts.isArrayLiteralExpression(value)) {
        value.elements.forEach((item, index) => addTargets(context, manifest, authoredRoot, source, item, field, subpath, conditionPath, entries, [...arrayOrdinals, index]));
    }
    else if (ts.isObjectLiteralExpression(value)) {
        for (const item of value.properties) {
            if (!ts.isPropertyAssignment(item) || !ts.isStringLiteral(item.name))
                continue;
            const name = item.name.text;
            if (field === "exports" && name.startsWith("."))
                addTargets(context, manifest, authoredRoot, source, item.initializer, field, name, conditionPath, entries, arrayOrdinals);
            else
                addTargets(context, manifest, authoredRoot, source, item.initializer, field, subpath, [...conditionPath, name], entries, arrayOrdinals);
        }
    }
    else {
        const target = stringOf(value);
        if (target === undefined) {
            entries.push({ ...positionOf(source, value), arrayOrdinals, conditionPath, field, module: undefined, state: "unknown", subpath, target: undefined });
            return;
        }
        if (isDataTarget(target))
            return;
        entries.push(makeEntry(context, source, manifest, authoredRoot, field, subpath, conditionPath, value, target, arrayOrdinals));
    }
};
const createPackageSurfaceQuery = (config) => {
    const manifest = node_path_1.default.posix.normalize(relative(config.manifestPath ?? "package.json"));
    const authoredRoot = node_path_1.default.posix.normalize(relative(config.authoredRoot));
    if (manifest.trim().length === 0 || /^(?:[A-Za-z]:\/|\/\/)/u.test(manifest) || node_path_1.default.posix.isAbsolute(manifest) || manifest === ".." || manifest.startsWith("../"))
        throw new Error("Package manifest path must stay inside the captured root.");
    if (authoredRoot.trim().length === 0 || /^(?:[A-Za-z]:\/|\/\/)/u.test(authoredRoot) || node_path_1.default.posix.isAbsolute(authoredRoot) || authoredRoot === ".." || authoredRoot.startsWith("../"))
        throw new Error("Package authored root must stay inside the captured package.");
    return {
        cacheKey: JSON.stringify(["native-v1", manifest, authoredRoot]),
        captures: (filePath) => relative(filePath) === manifest,
        key: exports.packageSurfaceFactsKey,
        collect(context) {
            const session = (0, ts7_session_1.requireQuerySession)(context);
            const text = context.files.text(manifest);
            if (text === undefined) {
                const uncaptured = context.files.provenance.limits.some(({ path: file }) => relative(file) === manifest);
                return [{ declarations: [], entries: [], manifest, packageName: undefined, state: uncaptured ? "uncaptured" : "missing" }];
            }
            let parsed;
            try {
                parsed = JSON.parse(text);
            }
            catch {
                return [{ declarations: [], entries: [], manifest, packageName: undefined, state: "invalid" }];
            }
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
                return [{ declarations: [], entries: [], manifest, packageName: undefined, state: "invalid" }];
            const lease = (0, ts7_session_1.hostForSession)(session).api.createSourceFile(context.files.absolute(manifest), text, {
                scriptKind: ts.ScriptKind.JSON,
            });
            const entries = [];
            let packageName;
            try {
                const source = lease.sourceFile;
                const statement = source.statements[0];
                if (!statement || !ts.isExpressionStatement(statement) || !ts.isObjectLiteralExpression(statement.expression))
                    return [{ declarations: [], entries: [], manifest, packageName: undefined, state: "invalid" }];
                const root = statement.expression;
                packageName = stringOf(propertyOf(root, "name")?.initializer);
                const exports = propertyOf(root, "exports");
                if (exports !== undefined)
                    addTargets(context, manifest, authoredRoot, source, exports.initializer, "exports", ".", [], entries);
                else {
                    for (const field of ["main", "module", "browser", "types", "typings"]) {
                        const prop = propertyOf(root, field);
                        if (prop !== undefined && !(field === "browser" && ts.isObjectLiteralExpression(prop.initializer)))
                            addTargets(context, manifest, authoredRoot, source, prop.initializer, field, ".", [], entries);
                    }
                }
                const versions = propertyOf(root, "typesVersions");
                if (versions !== undefined) {
                    if (ts.isObjectLiteralExpression(versions.initializer)) {
                        for (const version of versions.initializer.properties) {
                            if (!ts.isPropertyAssignment(version) || !ts.isStringLiteral(version.name))
                                continue;
                            const versionName = version.name.text;
                            if (!ts.isObjectLiteralExpression(version.initializer)) {
                                addTargets(context, manifest, authoredRoot, source, version.initializer, "typesVersions", ".", [versionName], entries);
                                continue;
                            }
                            for (const pattern of version.initializer.properties) {
                                if (!ts.isPropertyAssignment(pattern) || !ts.isStringLiteral(pattern.name))
                                    continue;
                                const patternName = pattern.name.text;
                                const subpath = patternName.startsWith("./") ? patternName : `./${patternName}`;
                                addTargets(context, manifest, authoredRoot, source, pattern.initializer, "typesVersions", subpath, [versionName], entries);
                            }
                        }
                    }
                    else
                        addTargets(context, manifest, authoredRoot, source, versions.initializer, "typesVersions", ".", [], entries);
                }
                if (exports === undefined && propertyOf(root, "main") === undefined) {
                    const implicit = makeEntry(context, source, manifest, authoredRoot, "index", ".", [], root, "index.js", []);
                    const matching = entries.findIndex(({ conditionPath, module, state, subpath }) => conditionPath.length === 0 && subpath === "." && state === "resolved" && module === implicit.module);
                    if (matching >= 0 && implicit.module !== undefined) {
                        const previous = entries[matching];
                        entries[matching] = { ...previous, field: `${previous.field}, index`, target: `${previous.target}, index.js` };
                    }
                    else if (implicit.state === "resolved" || entries.length === 0)
                        entries.push(implicit);
                }
            }
            finally {
                lease.dispose();
            }
            const bindings = (0, bindings_1.packageBindings)(session, context.rootDirectory, entries);
            const ambiguousExports = [];
            const coveredEntries = entries.map((entry) => {
                if (entry.state !== "resolved" || entry.module === undefined)
                    return entry;
                const source = session.sourceFor(entry.module);
                if (source === undefined)
                    return { ...entry, incomplete: ["The entry source was not registered"], relatedFiles: [entry.module] };
                const coverage = (0, export_resolution_1.inspectExportSurface)(source, bindings);
                ambiguousExports.push(...coverage.ambiguous);
                return {
                    ...entry,
                    ...(coverage.issues.length === 0 ? {} : { incomplete: coverage.issues }),
                    relatedFiles: coverage.files,
                };
            });
            return [{
                    declarations: (0, exports_1.collectPackageDeclarations)(coveredEntries, context, bindings, ambiguousExports), entries: coveredEntries, manifest,
                    packageName, state: "valid",
                }];
        },
    };
};
exports.createPackageSurfaceQuery = createPackageSurfaceQuery;
const packageSurfaceExtension = (config) => {
    const query = (0, exports.createPackageSurfaceQuery)(config);
    return (0, extensions_1.engineExtension)(query, (facts, base) => (0, normalise_1.normalisePackageSurface)(facts[0], base), `package-surface-normalizer-v5:${query.cacheKey ?? ""}`, (files) => (0, support_sources_1.packageSupportSources)(config, files));
};
exports.packageSurfaceExtension = packageSurfaceExtension;
