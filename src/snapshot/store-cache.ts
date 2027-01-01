/** Purpose: Persist engine store payloads under a caller-given directory outside the analysed repository. */
import fs from "node:fs";
import path from "node:path";

import type { CachedStorePayload, StoreCache } from "../engine/cache";
import { readStoreCacheFromGzipBuffer, writeStoreCacheToGzipFile } from "./store-cache-codec";

export const STORE_CACHE_VERSION = 8;

let tempCounter = 0;

/** Resolve symlinks along the deepest existing ancestor so non-existent child directories cannot mask an in-repo target. */
const resolveWithAncestor = (targetPath: string): string => {
  const absolute = path.resolve(targetPath);
  const tail: string[] = [];
  let cursor = absolute;
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) return absolute;
    tail.unshift(path.basename(cursor));
    cursor = parent;
  }
  return path.join(fs.realpathSync(cursor), ...tail);
};

const isInsideOrSame = (candidate: string, root: string): boolean =>
  candidate === root || candidate.startsWith(`${root}${path.sep}`);

/**
 * Verify that `directory` does not lie inside any analysed repository root, returning its resolved path.
 */
export const assertCacheDirectoryOutsideRoots = (directory: string, roots: readonly string[]): string => {
  if (directory.trim().length === 0) throw new Error("Store cache directory must be a non-empty path.");
  if (roots.length === 0 || roots.some((root) => root.trim().length === 0)) {
    throw new Error("Store cache requires explicit analysed repository roots.");
  }
  const resolvedCache = resolveWithAncestor(directory);
  for (const root of roots) {
    if (root.trim().length === 0) continue;
    const resolvedRoot = resolveWithAncestor(root);
    if (isInsideOrSame(resolvedCache, resolvedRoot)) {
      throw new Error(`Store cache directory must be outside the analysed repository (${resolvedRoot}): ${directory}`);
    }
  }
  return resolvedCache;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every((entry) => typeof entry === "string");

export const isJsonValue = (value: unknown, seen = new Set<object>()): boolean => {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || seen.has(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto !== null && proto !== Object.prototype) {
    const constructor = Object.getOwnPropertyDescriptor(proto, "constructor")?.value;
    if (
      Object.getPrototypeOf(proto) !== null || typeof constructor !== "function" || constructor.name !== "Object" || constructor.prototype !== proto
    ) return false;
  }
  seen.add(value);
  const valid = Array.isArray(value)
    ? value.every((item) => isJsonValue(item, seen))
    : Object.values(value).every((item) => item === undefined || isJsonValue(item, seen));
  seen.delete(value);
  return valid;
};

const isLimitFamilies = (value: unknown, limitCount: number): boolean =>
  Array.isArray(value) && value.every((entry) =>
    Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "number" &&
    Number.isInteger(entry[0]) && entry[0] >= 0 && entry[0] < limitCount && isStringArray(entry[1]));

const isLimitScopes = (value: unknown, limitCount: number): boolean =>
  Array.isArray(value) && value.every((entry) => Array.isArray(entry) && entry.length === 2 &&
    typeof entry[0] === "number" && Number.isInteger(entry[0]) && entry[0] >= 0 && entry[0] < limitCount &&
    isRecord(entry[1]) && isStringArray(entry[1].families) &&
    (entry[1].subjects === undefined || isStringArray(entry[1].subjects)) &&
    (entry[1].paths === undefined || isStringArray(entry[1].paths)));

const isValidPayload = (value: unknown, expectedKey: string): value is CachedStorePayload => {
  if (!isRecord(value) || value.v !== STORE_CACHE_VERSION || value.key !== expectedKey || !Array.isArray(value.outputs) || !Array.isArray(value.catalogs)) return false;
  if (!value.outputs.every((output) => isRecord(output) && typeof output.provider === "string" &&
    Array.isArray(output.entities) && output.entities.every(isRecord) && Array.isArray(output.relations) && output.relations.every(isRecord) &&
    Array.isArray(output.limits) && output.limits.every(isRecord) && isStringArray(output.collected) && isStringArray(output.universe) &&
    (output.limitFamilies === undefined || isLimitFamilies(output.limitFamilies, output.limits.length)) &&
    (output.limitScopes === undefined || isLimitScopes(output.limitScopes, output.limits.length)) &&
    (output.sourceGlobs === undefined || isStringArray(output.sourceGlobs)) &&
    (output.excludedDirectories === undefined || isStringArray(output.excludedDirectories)))) return false;
  return value.catalogs.every((catalog) => Array.isArray(catalog) && catalog.every((entry) =>
    Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" && Array.isArray(entry[1]) && entry[1].every((item) => isJsonValue(item))));
};

/**
 * Create a synchronous on-disk `StoreCache` storing `<key>.v8.gz` files inside `directory`.
 * Rejects any directory inside `excludeRoots` so caches are never written into the analysed repository.
 */
export const diskStoreCache = (
  directory: string,
  options: { readonly excludeRoots: readonly string[] },
): StoreCache => {
  const resolvedDir = assertCacheDirectoryOutsideRoots(directory, options.excludeRoots);
  return {
    get(key) {
      try {
        const file = path.join(resolvedDir, storeCacheFileName(key));
        const parsed = readStoreCacheFromGzipBuffer(fs.readFileSync(file));
        return isValidPayload(parsed, key) ? parsed : undefined;
      } catch {
        return undefined;
      }
    },
    set(key, payload) {
      fs.mkdirSync(resolvedDir, { recursive: true });
      const target = path.join(resolvedDir, storeCacheFileName(key));
      const temp = path.join(resolvedDir, `.${key}.${process.pid}.${tempCounter++}.tmp`);
      try {
        writeStoreCacheToGzipFile(temp, payload);
        fs.renameSync(temp, target);
      } catch (error) {
        try {
          if (fs.existsSync(temp)) fs.unlinkSync(temp);
        } catch {
          // Best-effort cleanup of incomplete temp file.
        }
        throw error;
      }
    },
  };
};

export const storeCacheFileName = (key: string): string => `${key}.v8.gz`;
