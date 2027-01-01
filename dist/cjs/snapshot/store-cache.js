"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.storeCacheFileName = exports.diskStoreCache = exports.isJsonValue = exports.assertCacheDirectoryOutsideRoots = exports.STORE_CACHE_VERSION = void 0;
/** Purpose: Persist engine store payloads under a caller-given directory outside the analysed repository. */
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const store_cache_codec_1 = require("./store-cache-codec");
exports.STORE_CACHE_VERSION = 8;
let tempCounter = 0;
/** Resolve symlinks along the deepest existing ancestor so non-existent child directories cannot mask an in-repo target. */
const resolveWithAncestor = (targetPath) => {
    const absolute = node_path_1.default.resolve(targetPath);
    const tail = [];
    let cursor = absolute;
    while (!node_fs_1.default.existsSync(cursor)) {
        const parent = node_path_1.default.dirname(cursor);
        if (parent === cursor)
            return absolute;
        tail.unshift(node_path_1.default.basename(cursor));
        cursor = parent;
    }
    return node_path_1.default.join(node_fs_1.default.realpathSync(cursor), ...tail);
};
const isInsideOrSame = (candidate, root) => candidate === root || candidate.startsWith(`${root}${node_path_1.default.sep}`);
/**
 * Verify that `directory` does not lie inside any analysed repository root, returning its resolved path.
 */
const assertCacheDirectoryOutsideRoots = (directory, roots) => {
    if (directory.trim().length === 0)
        throw new Error("Store cache directory must be a non-empty path.");
    if (roots.length === 0 || roots.some((root) => root.trim().length === 0)) {
        throw new Error("Store cache requires explicit analysed repository roots.");
    }
    const resolvedCache = resolveWithAncestor(directory);
    for (const root of roots) {
        if (root.trim().length === 0)
            continue;
        const resolvedRoot = resolveWithAncestor(root);
        if (isInsideOrSame(resolvedCache, resolvedRoot)) {
            throw new Error(`Store cache directory must be outside the analysed repository (${resolvedRoot}): ${directory}`);
        }
    }
    return resolvedCache;
};
exports.assertCacheDirectoryOutsideRoots = assertCacheDirectoryOutsideRoots;
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isStringArray = (value) => Array.isArray(value) && value.every((entry) => typeof entry === "string");
const isJsonValue = (value, seen = new Set()) => {
    if (value === null || typeof value === "string" || typeof value === "boolean")
        return true;
    if (typeof value === "number")
        return Number.isFinite(value);
    if (typeof value !== "object" || seen.has(value))
        return false;
    const proto = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && proto !== null && proto !== Object.prototype) {
        const constructor = Object.getOwnPropertyDescriptor(proto, "constructor")?.value;
        if (Object.getPrototypeOf(proto) !== null || typeof constructor !== "function" || constructor.name !== "Object" || constructor.prototype !== proto)
            return false;
    }
    seen.add(value);
    const valid = Array.isArray(value)
        ? value.every((item) => (0, exports.isJsonValue)(item, seen))
        : Object.values(value).every((item) => item === undefined || (0, exports.isJsonValue)(item, seen));
    seen.delete(value);
    return valid;
};
exports.isJsonValue = isJsonValue;
const isLimitFamilies = (value, limitCount) => Array.isArray(value) && value.every((entry) => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "number" &&
    Number.isInteger(entry[0]) && entry[0] >= 0 && entry[0] < limitCount && isStringArray(entry[1]));
const isLimitScopes = (value, limitCount) => Array.isArray(value) && value.every((entry) => Array.isArray(entry) && entry.length === 2 &&
    typeof entry[0] === "number" && Number.isInteger(entry[0]) && entry[0] >= 0 && entry[0] < limitCount &&
    isRecord(entry[1]) && isStringArray(entry[1].families) &&
    (entry[1].subjects === undefined || isStringArray(entry[1].subjects)) &&
    (entry[1].paths === undefined || isStringArray(entry[1].paths)));
const isValidPayload = (value, expectedKey) => {
    if (!isRecord(value) || value.v !== exports.STORE_CACHE_VERSION || value.key !== expectedKey || !Array.isArray(value.outputs) || !Array.isArray(value.catalogs))
        return false;
    if (!value.outputs.every((output) => isRecord(output) && typeof output.provider === "string" &&
        Array.isArray(output.entities) && output.entities.every(isRecord) && Array.isArray(output.relations) && output.relations.every(isRecord) &&
        Array.isArray(output.limits) && output.limits.every(isRecord) && isStringArray(output.collected) && isStringArray(output.universe) &&
        (output.limitFamilies === undefined || isLimitFamilies(output.limitFamilies, output.limits.length)) &&
        (output.limitScopes === undefined || isLimitScopes(output.limitScopes, output.limits.length)) &&
        (output.sourceGlobs === undefined || isStringArray(output.sourceGlobs)) &&
        (output.excludedDirectories === undefined || isStringArray(output.excludedDirectories))))
        return false;
    return value.catalogs.every((catalog) => Array.isArray(catalog) && catalog.every((entry) => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" && Array.isArray(entry[1]) && entry[1].every((item) => (0, exports.isJsonValue)(item))));
};
/**
 * Create a synchronous on-disk `StoreCache` storing `<key>.v8.gz` files inside `directory`.
 * Rejects any directory inside `excludeRoots` so caches are never written into the analysed repository.
 */
const diskStoreCache = (directory, options) => {
    const resolvedDir = (0, exports.assertCacheDirectoryOutsideRoots)(directory, options.excludeRoots);
    return {
        get(key) {
            try {
                const file = node_path_1.default.join(resolvedDir, (0, exports.storeCacheFileName)(key));
                const parsed = (0, store_cache_codec_1.readStoreCacheFromGzipBuffer)(node_fs_1.default.readFileSync(file));
                return isValidPayload(parsed, key) ? parsed : undefined;
            }
            catch {
                return undefined;
            }
        },
        set(key, payload) {
            node_fs_1.default.mkdirSync(resolvedDir, { recursive: true });
            const target = node_path_1.default.join(resolvedDir, (0, exports.storeCacheFileName)(key));
            const temp = node_path_1.default.join(resolvedDir, `.${key}.${process.pid}.${tempCounter++}.tmp`);
            try {
                (0, store_cache_codec_1.writeStoreCacheToGzipFile)(temp, payload);
                node_fs_1.default.renameSync(temp, target);
            }
            catch (error) {
                try {
                    if (node_fs_1.default.existsSync(temp))
                        node_fs_1.default.unlinkSync(temp);
                }
                catch {
                    // Best-effort cleanup of incomplete temp file.
                }
                throw error;
            }
        },
    };
};
exports.diskStoreCache = diskStoreCache;
const storeCacheFileName = (key) => `${key}.v8.gz`;
exports.storeCacheFileName = storeCacheFileName;
