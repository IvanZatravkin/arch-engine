"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.isExcludedPath = void 0;
/** Purpose: Match explicit provider exclusions before enumeration and snapshot reads. */
const node_path_1 = __importDefault(require("node:path"));
const source_globs_1 = require("../core/source-globs");
const normalizeRelative = (value) => node_path_1.default.posix.normalize(value.replace(/\\/gu, "/")).replace(/^\.\//u, "").replace(/\/+$/u, "");
const hasGlobTokens = (pattern) => /[*?{]/u.test(pattern);
const compileExcludeMatcher = (patterns) => {
    const normalized = patterns.map(normalizeRelative).filter((entry) => entry.length > 0 && entry !== ".");
    const matchers = normalized.map((entry) => hasGlobTokens(entry)
        ? { kind: "glob", regex: (0, source_globs_1.globRegex)(entry) }
        : { kind: "prefix", prefix: entry });
    return (relativePath) => {
        const clean = normalizeRelative(relativePath);
        if (clean === "." || clean === "")
            return false;
        return matchers.some((matcher) => matcher.kind === "glob"
            ? matcher.regex.test(clean)
            : clean === matcher.prefix || clean.startsWith(`${matcher.prefix}/`));
    };
};
const isExcludedPath = (relativePath, excludePaths) => excludePaths.length > 0 && compileExcludeMatcher(excludePaths)(relativePath);
exports.isExcludedPath = isExcludedPath;
