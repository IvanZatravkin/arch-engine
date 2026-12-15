"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.packageSurfaceExtension = exports.createPackageSurfaceQuery = exports.packageSurfaceFactsKey = void 0;
/** Purpose: Collect captured TypeScript package-entry and exported-symbol facts. */
const node_path_1 = __importDefault(require("node:path"));
const ts_morph_1 = require("ts-morph");
const extensions_1 = require("../../engine/extensions");
const support_sources_1 = require("./support-sources");
const normalise_1 = require("./normalise");
const exports_1 = require("./exports");
const export_resolution_1 = require("./export-resolution");
const index_1 = require("../index");
exports.packageSurfaceFactsKey = { id: "package-surface" };
const relative = (value) => value.replaceAll("\\", "/");
const positionOf = (source, node) => {
    const { character, line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    const end = source.getLineAndCharacterOfPosition(node.getEnd());
    return { column: character + 1, endColumn: end.character + 1, endLine: end.line + 1, line: line + 1 };
};
const propertyOf = (node, name) => ts_morph_1.ts.isObjectLiteralExpression(node)
    ? node.properties.find((item) => ts_morph_1.ts.isPropertyAssignment(item) &&
        ts_morph_1.ts.isStringLiteralLike(item.name) && item.name.text === name)
    : undefined;
const stringOf = (node) => node !== undefined && ts_morph_1.ts.isStringLiteralLike(node) ? node.text : undefined;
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
    const project = (0, index_1.requireQueryProject)(context);
    const candidates = [stem, `${stem}/index`].flatMap((base) => [".ts", ".tsx", ".mts", ".cts", ".d.ts", ".d.mts", ".d.cts", ".js", ".jsx", ".mjs", ".cjs"]
        .map((extension) => `${base}${extension}`));
    const selectedIndex = candidates.findIndex((candidate) => project.getSourceFile(context.files.absolute(candidate)) !== undefined);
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
    if (value.kind === ts_morph_1.ts.SyntaxKind.NullKeyword) {
        entries.push(makeEntry(context, source, manifest, authoredRoot, field, subpath, conditionPath, value, undefined, arrayOrdinals));
    }
    else if (ts_morph_1.ts.isArrayLiteralExpression(value)) {
        value.elements.forEach((item, index) => addTargets(context, manifest, authoredRoot, source, item, field, subpath, conditionPath, entries, [...arrayOrdinals, index]));
    }
    else if (ts_morph_1.ts.isObjectLiteralExpression(value)) {
        for (const item of value.properties) {
            if (!ts_morph_1.ts.isPropertyAssignment(item))
                continue;
            const name = item.name.getText(source).replace(/^['"]|['"]$/gu, "");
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
        cacheKey: JSON.stringify([manifest, authoredRoot]),
        captures: (filePath) => relative(filePath) === manifest,
        key: exports.packageSurfaceFactsKey,
        collect(context) {
            (0, index_1.requireQueryProject)(context);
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
            const source = ts_morph_1.ts.parseJsonText(manifest, text);
            const root = source.statements[0]?.expression;
            if (root === undefined || !ts_morph_1.ts.isObjectLiteralExpression(root))
                return [{ declarations: [], entries: [], manifest, packageName: undefined, state: "invalid" }];
            const entries = [];
            const exports = propertyOf(root, "exports");
            if (exports !== undefined)
                addTargets(context, manifest, authoredRoot, source, exports.initializer, "exports", ".", [], entries);
            else {
                for (const field of ["main", "module", "browser", "types", "typings"]) {
                    const prop = propertyOf(root, field);
                    if (prop !== undefined && !(field === "browser" && ts_morph_1.ts.isObjectLiteralExpression(prop.initializer)))
                        addTargets(context, manifest, authoredRoot, source, prop.initializer, field, ".", [], entries);
                }
            }
            const versions = propertyOf(root, "typesVersions");
            if (versions !== undefined) {
                if (ts_morph_1.ts.isObjectLiteralExpression(versions.initializer)) {
                    for (const version of versions.initializer.properties) {
                        if (!ts_morph_1.ts.isPropertyAssignment(version))
                            continue;
                        const versionName = version.name.getText(source).replace(/^['"]|['"]$/gu, "");
                        if (!ts_morph_1.ts.isObjectLiteralExpression(version.initializer)) {
                            addTargets(context, manifest, authoredRoot, source, version.initializer, "typesVersions", ".", [versionName], entries);
                            continue;
                        }
                        for (const pattern of version.initializer.properties) {
                            if (!ts_morph_1.ts.isPropertyAssignment(pattern))
                                continue;
                            const patternName = pattern.name.getText(source).replace(/^['"]|['"]$/gu, "");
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
            const project = (0, index_1.requireQueryProject)(context);
            const ambiguousExports = [];
            const coveredEntries = entries.map((entry) => {
                if (entry.state !== "resolved" || entry.module === undefined)
                    return entry;
                const source = project.getSourceFile(context.files.absolute(entry.module));
                if (source === undefined)
                    return { ...entry, incomplete: ["The entry source was not registered"], relatedFiles: [entry.module] };
                const coverage = (0, export_resolution_1.inspectExportSurface)(source, context.rootDirectory);
                ambiguousExports.push(...coverage.ambiguous);
                return {
                    ...entry,
                    ...(coverage.issues.length === 0 ? {} : { incomplete: coverage.issues }),
                    relatedFiles: coverage.files,
                };
            });
            const name = propertyOf(root, "name");
            return [{
                    declarations: (0, exports_1.collectPackageDeclarations)(coveredEntries, context, project, ambiguousExports), entries: coveredEntries, manifest,
                    packageName: name === undefined ? undefined : stringOf(name.initializer), state: "valid",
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
