"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.directoryCouldMatchGlob = exports.literalDirectoryPrefix = exports.SOURCE_SELECTION_VERSION = exports.expandGlobBraces = exports.uncapturedForPatterns = exports.filesForPattern = exports.isExcludedDirectory = exports.isSourceFile = exports.SOURCE_GLOB = exports.globRegex = void 0;
/** Purpose: Select the source files a config's globs name, from the snapshot's file list. */
const languages_1 = require("../languages");
const escapeRegex = (value) => value.replace(/[|\\{}()[\]^$+?.]/gu, "\\$&");
// Only the TypeScript provider requires exact extension case in wildcard globs.
const caseInsensitiveExtensions = new Set(languages_1.LANGUAGE_REGISTRY.filter((entry) => entry.collector !== "typescript")
    .flatMap((entry) => entry.extensions.map((ext) => ext.slice(1).toLowerCase())));
const globRegex = (pattern) => {
    const hasWildcard = /[*?{]/u.test(pattern);
    // Non-TypeScript registered extensions are case-insensitive in wildcard globs; literal paths match exact case.
    const extensionSuffix = (ext) => hasWildcard && caseInsensitiveExtensions.has(ext.toLowerCase())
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
        if (hasWildcard && character === "." && caseInsensitiveExtensions.has(pattern.slice(index + 1).toLowerCase())) {
            expression += "\\." + extensionSuffix(pattern.slice(index + 1));
            break;
        }
        if (character === "{") {
            const end = pattern.indexOf("}", index);
            if (end < 0)
                throw new Error(`Invalid source glob: ${pattern}`);
            const literal = pattern[index - 1] === "." && end === pattern.length - 1 ? extensionSuffix : escapeRegex;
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
exports.SOURCE_GLOB = (0, languages_1.getLanguage)("typescript").sourceGlobs[0];
const sourcePattern = (0, exports.globRegex)(exports.SOURCE_GLOB);
const isSourceFile = (filePath) => sourcePattern.test(filePath) && !/\.d\.[cm]?ts$/u.test(filePath);
exports.isSourceFile = isSourceFile;
/** A path is excluded when it is, or lies under, one of the config's excluded directories. */
const isExcludedDirectory = (directory, excludedDirectories) => excludedDirectories.some((entry) => directory === entry || directory.startsWith(`${entry}/`));
exports.isExcludedDirectory = isExcludedDirectory;
const matchesPattern = (pattern, excludedDirectories) => {
    const matcher = (0, exports.globRegex)(pattern);
    return (filePath) => matcher.test(filePath) && !(0, exports.isExcludedDirectory)(filePath, excludedDirectories);
};
/** Captured files matching the pattern outside excluded directories. */
const filesForPattern = (files, pattern, excludedDirectories) => {
    const matches = matchesPattern(pattern, excludedDirectories);
    return files.listFiles().filter((filePath) => files.text(filePath) !== undefined && matches(filePath));
};
exports.filesForPattern = filesForPattern;
/** Uncaptured files the same config globs and exclusions would have selected had they been captured. */
const uncapturedForPatterns = (files, patterns, excludedDirectories) => {
    const matchers = patterns.map((pattern) => matchesPattern(pattern, excludedDirectories));
    return [...new Set(files.provenance.limits
            .filter(({ kind }) => kind !== "directory")
            .map(({ path: filePath }) => filePath)
            .filter((filePath) => matchers.some((matches) => matches(filePath))))].sort();
};
exports.uncapturedForPatterns = uncapturedForPatterns;
const expandBraceOnce = (pattern) => {
    const open = pattern.indexOf("{");
    const close = open < 0 ? -1 : pattern.indexOf("}", open);
    if (open < 0 || close < 0)
        return [pattern];
    const prefix = pattern.slice(0, open);
    const suffix = pattern.slice(close + 1);
    return pattern.slice(open + 1, close).split(",").map((choice) => `${prefix}${choice}${suffix}`);
};
/** Expand brace alternations; returns undefined when expansion is too complex or unbalanced to disprove safely. */
const expandGlobBraces = (pattern) => {
    let results = [pattern];
    for (let pass = 0; pass < 4 && results.some((item) => item.includes("{")); pass += 1) {
        const next = results.flatMap(expandBraceOnce);
        if (next.length > 64)
            return undefined;
        results = next;
    }
    return results.some((item) => item.includes("{")) ? undefined : results;
};
exports.expandGlobBraces = expandGlobBraces;
/** Bumped when source/exclusion selection semantics change so stale cached stores miss. */
exports.SOURCE_SELECTION_VERSION = 2;
const literalDirectoryPrefix = (glob) => {
    const directories = glob.split("/").slice(0, -1);
    const end = directories.findIndex((segment) => /[?*{]/u.test(segment));
    return directories.slice(0, end < 0 ? directories.length : end).join("/");
};
exports.literalDirectoryPrefix = literalDirectoryPrefix;
const directoriesOverlap = (left, right) => left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
/** Literal directory prefixes can disprove overlap only when their paths are disjoint. */
const directoryCouldMatchGlob = (directory, excludedDirectories, queryGlob, sourceGlob) => {
    const omitted = directory === "." ? "" : directory.replace(/\/+$/u, "");
    if (omitted !== "" && (0, exports.isExcludedDirectory)(omitted, excludedDirectories))
        return false;
    const prefix = (0, exports.literalDirectoryPrefix)(queryGlob);
    if (prefix !== "" && (0, exports.isExcludedDirectory)(prefix, excludedDirectories))
        return false;
    const sourcePrefix = sourceGlob === undefined ? "" : (0, exports.literalDirectoryPrefix)(sourceGlob);
    if (sourcePrefix !== "" && (0, exports.isExcludedDirectory)(sourcePrefix, excludedDirectories))
        return false;
    return (prefix === "" || omitted === "" || directoriesOverlap(omitted, prefix)) &&
        (sourcePrefix === "" || omitted === "" || directoriesOverlap(omitted, sourcePrefix)) &&
        (prefix === "" || sourcePrefix === "" || directoriesOverlap(prefix, sourcePrefix));
};
exports.directoryCouldMatchGlob = directoryCouldMatchGlob;
