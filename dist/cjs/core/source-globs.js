"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.uncapturedForPatterns = exports.filesForPattern = exports.isExcludedDirectory = exports.isSourceFile = exports.SOURCE_GLOB = exports.globRegex = void 0;
/** Purpose: Select the source files a config's globs name, from the snapshot's file list. */
const node_path_1 = __importDefault(require("node:path"));
const escapeRegex = (value) => value.replace(/[|\\{}()[\]^$+?.]/gu, "\\$&");
const globRegex = (pattern) => {
    // Shader extensions are case-insensitive in source globs. Keep directory and stem identity exact.
    const shaderSuffix = (ext) => /^w[ge]sl$/iu.test(ext)
        ? ext.replace(/[a-z]/giu, (letter) => `[${letter.toLowerCase()}${letter.toUpperCase()}]`) : escapeRegex(ext);
    let expression = "^";
    for (let index = 0; index < pattern.length;) {
        if (pattern.startsWith("**/", index)) {
            expression += "(?:.*/)?";
            index += 3;
            continue;
        }
        if (pattern.startsWith("**", index)) {
            expression += ".*";
            index += 2;
            continue;
        }
        const character = pattern[index];
        if (character === "?") {
            expression += "[^/]";
            index += 1;
            continue;
        }
        if (character === "*") {
            expression += "[^/]*";
            index += 1;
            continue;
        }
        if (character === "." && /^w[ge]sl$/iu.test(pattern.slice(index + 1))) {
            expression += "\\." + shaderSuffix(pattern.slice(index + 1));
            break;
        }
        if (character === "{") {
            const end = pattern.indexOf("}", index);
            if (end < 0)
                throw new Error(`Invalid source glob: ${pattern}`);
            const literal = pattern[index - 1] === "." && end === pattern.length - 1 ? shaderSuffix : escapeRegex;
            const choices = pattern.slice(index + 1, end).split(",").map(literal).join("|");
            expression += `(?:${choices})`;
            index = end + 1;
            continue;
        }
        expression += escapeRegex(character);
        index += 1;
    }
    return new RegExp(`${expression}$`, "u");
};
exports.globRegex = globRegex;
exports.SOURCE_GLOB = "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}";
const sourcePattern = (0, exports.globRegex)(exports.SOURCE_GLOB);
const isSourceFile = (filePath) => sourcePattern.test(filePath) && !filePath.endsWith(".d.ts");
exports.isSourceFile = isSourceFile;
/** The directory a walk would start from: the literal prefix, or the nearest existing ancestor of it. */
const walkRoot = (files, pattern) => {
    const wildcard = pattern.search(/[?*{]/u);
    const prefix = (wildcard < 0 ? pattern : pattern.slice(0, wildcard)).replace(/\/$/u, "");
    if (wildcard < 0 && files.fileExists(files.absolute(prefix)))
        return node_path_1.default.posix.dirname(prefix) === "." ? "" : node_path_1.default.posix.dirname(prefix);
    let directory = prefix;
    while (directory !== "" && !files.directoryExists(files.absolute(directory))) {
        directory = node_path_1.default.posix.dirname(directory) === "." ? "" : node_path_1.default.posix.dirname(directory);
    }
    return directory;
};
/** A directory is excluded when it is, or lies under, one of the config's excluded directories. */
const isExcludedDirectory = (directory, excludedDirectories) => excludedDirectories.some((entry) => directory === entry || directory.startsWith(`${entry}/`));
exports.isExcludedDirectory = isExcludedDirectory;
const matchesPattern = (files, pattern, excludedDirectories) => {
    const matcher = (0, exports.globRegex)(pattern);
    const root = walkRoot(files, pattern);
    return (filePath) => {
        if (!matcher.test(filePath))
            return false;
        for (let directory = node_path_1.default.posix.dirname(filePath); directory !== "." && directory !== root && directory !== ""; directory = node_path_1.default.posix.dirname(directory)) {
            if ((0, exports.isExcludedDirectory)(directory, excludedDirectories))
                return false;
        }
        return true;
    };
};
/** Captured files matching the pattern, outside excluded directories below the walk root. */
const filesForPattern = (files, pattern, excludedDirectories) => {
    const matches = matchesPattern(files, pattern, excludedDirectories);
    return files.listFiles().filter((filePath) => files.text(filePath) !== undefined && matches(filePath));
};
exports.filesForPattern = filesForPattern;
/** Uncaptured files the same config globs and exclusions would have selected had they been captured. */
const uncapturedForPatterns = (files, patterns, excludedDirectories) => {
    const matchers = patterns.map((pattern) => matchesPattern(files, pattern, excludedDirectories));
    return [...new Set(files.provenance.limits
            .filter(({ kind }) => kind !== "directory")
            .map(({ path: filePath }) => filePath)
            .filter((filePath) => matchers.some((matches) => matches(filePath))))].sort();
};
exports.uncapturedForPatterns = uncapturedForPatterns;
