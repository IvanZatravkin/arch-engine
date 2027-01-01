"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.packageSupportSources = void 0;
const node_path_1 = __importDefault(require("node:path"));
const relative = (value) => value.replaceAll("\\", "/");
const declarationExtensions = [".d.ts", ".d.mts", ".d.cts"];
const nodeModulesSegment = /(?:^|\/)node_modules(?:\/|$)/u;
const targetsOf = (value) => {
    if (typeof value === "string")
        return [value];
    if (Array.isArray(value))
        return value.flatMap(targetsOf);
    if (typeof value === "object" && value !== null)
        return Object.values(value).flatMap(targetsOf);
    return [];
};
const declarationCandidates = (authored) => {
    const stem = authored.replace(/(?:\.d)?\.[cm]?[jt]sx?$/u, "");
    return [stem, `${stem}/index`].flatMap((base) => declarationExtensions.map((extension) => `${base}${extension}`));
};
const wildcardMatchers = (authored) => {
    const patterns = declarationExtensions.some((extension) => authored.endsWith(extension))
        ? [authored]
        : declarationCandidates(authored);
    return patterns.map((pattern) => {
        const source = pattern
            .split("*")
            .map((part) => part.replace(/[|\\{}()[\]^$+?.]/gu, "\\$&"))
            .join(".*");
        return new RegExp(`^${source}$`, "u");
    });
};
const packageSupportSources = (config, files) => {
    const manifest = node_path_1.default.posix.normalize(relative(config.manifestPath ?? "package.json"));
    const text = files.text(manifest);
    if (text === undefined)
        return [];
    let value;
    try {
        value = JSON.parse(text);
    }
    catch {
        return [];
    }
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return [];
    const record = value;
    const entryTargets = record.exports === undefined
        ? [record.types, record.typings, record.main, record.module, ...(typeof record.browser === "string" ? [record.browser] : [])]
            .filter((target) => typeof target === "string")
        : targetsOf(record.exports);
    const declarations = [
        ...entryTargets,
        ...(record.exports === undefined && record.main === undefined ? ["index.js"] : []),
        ...targetsOf(record.typesVersions),
    ];
    const packageRoot = node_path_1.default.posix.dirname(manifest) === "." ? "" : node_path_1.default.posix.dirname(manifest);
    const root = node_path_1.default.posix.normalize(node_path_1.default.posix.join(packageRoot, relative(config.authoredRoot)));
    const selected = new Set();
    const capturedFiles = files.listFiles().filter((file) => files.text(file) !== undefined && !nodeModulesSegment.test(file));
    for (const target of declarations) {
        if (/^(?:[A-Za-z]:[\\/]|\\\\|\/)/u.test(target))
            continue;
        const normalized = node_path_1.default.posix.normalize(target.replaceAll("\\", "/").replace(/^\.\//u, ""));
        if (normalized === ".." || normalized.startsWith("../"))
            continue;
        const authored = node_path_1.default.posix.join(root, normalized);
        if (authored.includes("*")) {
            const matchers = wildcardMatchers(authored);
            for (const file of capturedFiles)
                if (matchers.some((matcher) => matcher.test(file)))
                    selected.add(file);
            continue;
        }
        const found = declarationCandidates(authored).find((candidate) => files.text(candidate) !== undefined);
        if (found !== undefined)
            selected.add(found);
    }
    return [...selected].sort();
};
exports.packageSupportSources = packageSupportSources;
