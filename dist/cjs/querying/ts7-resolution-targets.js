"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.missingTarget = exports.capturedTarget = exports.mappedPaths = exports.manifestAt = exports.packageNameOf = exports.isBareSpecifier = void 0;
/** Purpose: Describe unbound imports and resource endpoints without creating compiler bindings. */
const node_module_1 = require("node:module");
const node_path_1 = __importDefault(require("node:path"));
const module_specifiers_1 = require("./module-specifiers");
Object.defineProperty(exports, "isBareSpecifier", { enumerable: true, get: function () { return module_specifiers_1.isBareSpecifier; } });
Object.defineProperty(exports, "packageNameOf", { enumerable: true, get: function () { return module_specifiers_1.packageNameOf; } });
const manifestAt = (text) => {
    if (text === undefined)
        return undefined;
    try {
        const manifest = JSON.parse(text);
        if (manifest !== null && typeof manifest === "object" && !Array.isArray(manifest))
            return manifest;
    }
    catch (error) {
        // The module collector reports malformed manifests in its own strict or tolerant scope.
        if (!(error instanceof SyntaxError))
            throw error;
    }
    return undefined;
};
exports.manifestAt = manifestAt;
const mappedPaths = (paths, name) => {
    if (paths === undefined)
        return undefined;
    const exact = Object.hasOwn(paths, name);
    const pattern = exact ? name : Object.keys(paths).filter((key) => {
        const star = key.indexOf("*");
        return star >= 0 && name.length >= key.length - 1 && name.startsWith(key.slice(0, star)) && name.endsWith(key.slice(star + 1));
    }).sort((a, b) => b.indexOf("*") - a.indexOf("*"))[0];
    if (pattern === undefined)
        return undefined;
    const star = pattern.indexOf("*");
    const part = exact ? "" : name.slice(star, name.length - (pattern.length - star - 1));
    return { pattern, targets: paths[pattern].map((target) => target.replace("*", () => part)) };
};
exports.mappedPaths = mappedPaths;
const candidateFiles = (absolute) => {
    const suffixes = [".ts", ".tsx", ".d.ts", ".js", ".jsx", ".json"];
    const variants = [absolute, ...suffixes.map((suffix) => absolute + suffix),
        ...suffixes.map((suffix) => node_path_1.default.join(absolute, "index" + suffix))];
    if (/\.jsx?$/iu.test(absolute))
        variants.unshift(...suffixes.slice(0, 3).map((ext) => absolute.replace(/\.jsx?$/iu, ext)));
    if (/\.[mc]js$/iu.test(absolute))
        variants.unshift(absolute.replace(/js$/iu, "ts"));
    return variants;
};
const capturedTarget = (files, absolute) => {
    const relative = files.relative(absolute);
    if (relative === undefined)
        return { state: "local-missing", reason: "outside the captured project" };
    const file = files.snapshot.links[relative] ?? relative;
    return { state: file.split("/").includes("node_modules") ? "external" : "internal", file };
};
exports.capturedTarget = capturedTarget;
const missingTarget = (files, bytes, options, baseUrl) => {
    const omitted = new Set(files.provenance.limits.filter(({ kind }) => kind === "file").map(({ path: file }) => file));
    // The directory capture inventories unselected assets without supplying text to the compiler.
    const resources = new Set();
    for (const { kind, reason, path: file } of files.snapshot.uncaptured) {
        if (kind !== "file" || reason !== "not-selected" || omitted.has(file))
            continue;
        if (/\.json$/iu.test(file) || file.split("/").includes("node_modules"))
            continue;
        resources.add(file);
    }
    // Only the provider's listing applies path exclusions to inventory-only resources.
    let visible;
    const visibleResource = (file) => {
        if (!resources.has(file))
            return false;
        visible ??= new Set(files.listFiles());
        return visible.has(file);
    };
    const manifest = (0, exports.manifestAt)(bytes.get(files.absolute("package.json")));
    const declared = (0, module_specifiers_1.dependencyNames)(manifest);
    return (name, directory) => {
        const mapped = (0, exports.mappedPaths)(options.paths, name);
        const relative = !(0, module_specifiers_1.isBareSpecifier)(name);
        const local = name.startsWith("/") ? node_path_1.default.resolve(files.root, name.slice(1)) : node_path_1.default.resolve(directory, name);
        const paths = relative ? [local] : mapped?.targets ?? [];
        const base = baseUrl === undefined || relative || mapped !== undefined ? [] : [node_path_1.default.resolve(baseUrl, name)];
        const candidates = paths.map((file) => node_path_1.default.relative(files.root, file).split(node_path_1.default.sep).join("/"));
        for (const target of [...paths, ...base]) {
            const file = files.relative(target);
            if (file === undefined)
                continue;
            if (!/\.[cm]?[jt]sx?$/iu.test(target) && (bytes.has(target) || visibleResource(file))) {
                return (0, exports.capturedTarget)(files, target);
            }
            const missing = candidateFiles(target).map((entry) => files.relative(entry))
                .find((entry) => entry !== undefined && omitted.has(entry));
            if (missing !== undefined)
                return { state: "uncaptured", file: missing };
        }
        if (relative)
            return { state: "local-missing", candidates, reason: "relative/absolute project import" };
        if (name.startsWith("#") && mapped === undefined) {
            return { state: "local-missing", candidates: [], reason: "package-private import requires captured package imports mapping" };
        }
        const builtin = (0, node_module_1.isBuiltin)(name);
        const known = declared.has((0, module_specifiers_1.packageNameOf)(name));
        if (mapped !== undefined && !(mapped.pattern === "*" && (builtin || known))) {
            return { state: "local-missing", candidates, reason: `tsconfig paths: ${mapped.pattern}` };
        }
        for (const entry of base) {
            const file = files.relative(entry);
            if (file !== undefined && candidateFiles(entry).some((candidate) => bytes.has(candidate))) {
                return { state: "local-missing", candidates: [file], reason: "baseUrl target present in inventory but unavailable to compiler" };
            }
        }
        if (builtin || known)
            return { state: "external", reason: builtin ? "Node built-in" : "declared package" };
        return { state: "unclassified", reason: "bare module has no captured resolution or declaration" };
    };
};
exports.missingTarget = missingTarget;
