/** Purpose: Select the source files a config's globs name, from the snapshot's file list. */
import { LANGUAGE_REGISTRY, getLanguage } from "../languages";
import type { SnapshotFileSystem } from "../snapshot";

const escapeRegex = (value: string): string => value.replace(/[|\\{}()[\]^$+?.]/gu, "\\$&");
// Only the TypeScript provider requires exact extension case in wildcard globs.
const caseInsensitiveExtensions = new Set(
  LANGUAGE_REGISTRY.filter((entry) => entry.collector !== "typescript")
    .flatMap((entry) => entry.extensions.map((ext) => ext.slice(1).toLowerCase())),
);

export const globRegex = (pattern: string): RegExp => {
  const hasWildcard = /[*?{]/u.test(pattern);
  // Non-TypeScript registered extensions are case-insensitive in wildcard globs; literal paths match exact case.
  const extensionSuffix = (ext: string): string => hasWildcard && caseInsensitiveExtensions.has(ext.toLowerCase())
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
      if (end < 0) throw new Error(`Invalid source glob: ${pattern}`);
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

export const SOURCE_GLOB = getLanguage("typescript")!.sourceGlobs[0]!;
const sourcePattern = globRegex(SOURCE_GLOB);
export const isSourceFile = (filePath: string): boolean => sourcePattern.test(filePath) && !/\.d\.[cm]?ts$/u.test(filePath);

/** A path is excluded when it is, or lies under, one of the config's excluded directories. */
export const isExcludedDirectory = (directory: string, excludedDirectories: readonly string[]): boolean =>
  excludedDirectories.some((entry) => directory === entry || directory.startsWith(`${entry}/`));

const matchesPattern = (
  pattern: string,
  excludedDirectories: readonly string[],
): ((filePath: string) => boolean) => {
  const matcher = globRegex(pattern);
  return (filePath: string): boolean => matcher.test(filePath) && !isExcludedDirectory(filePath, excludedDirectories);
};

/** Captured files matching the pattern outside excluded directories. */
export const filesForPattern = (
  files: SnapshotFileSystem,
  pattern: string,
  excludedDirectories: readonly string[],
): string[] => {
  const matches = matchesPattern(pattern, excludedDirectories);
  return files.listFiles().filter((filePath) => files.text(filePath) !== undefined && matches(filePath));
};

/** Uncaptured files the same config globs and exclusions would have selected had they been captured. */
export const uncapturedForPatterns = (
  files: SnapshotFileSystem,
  patterns: readonly string[],
  excludedDirectories: readonly string[],
): string[] => {
  const matchers = patterns.map((pattern) => matchesPattern(pattern, excludedDirectories));
  return [...new Set(files.provenance.limits
    .filter(({ kind }) => kind !== "directory")
    .map(({ path: filePath }) => filePath)
    .filter((filePath) => matchers.some((matches) => matches(filePath))))].sort();
};

const expandBraceOnce = (pattern: string): readonly string[] => {
  const open = pattern.indexOf("{");
  const close = open < 0 ? -1 : pattern.indexOf("}", open);
  if (open < 0 || close < 0) return [pattern];
  const prefix = pattern.slice(0, open);
  const suffix = pattern.slice(close + 1);
  return pattern.slice(open + 1, close).split(",").map((choice) => `${prefix}${choice}${suffix}`);
};

/** Expand brace alternations; returns undefined when expansion is too complex or unbalanced to disprove safely. */
export const expandGlobBraces = (pattern: string): readonly string[] | undefined => {
  let results = [pattern];
  for (let pass = 0; pass < 4 && results.some((item) => item.includes("{")); pass += 1) {
    const next = results.flatMap(expandBraceOnce);
    if (next.length > 64) return undefined;
    results = next;
  }
  return results.some((item) => item.includes("{")) ? undefined : results;
};

/** Bumped when source/exclusion selection semantics change so stale cached stores miss. */
export const SOURCE_SELECTION_VERSION = 2;

export const literalDirectoryPrefix = (glob: string): string => {
  const directories = glob.split("/").slice(0, -1);
  const end = directories.findIndex((segment) => /[?*{]/u.test(segment));
  return directories.slice(0, end < 0 ? directories.length : end).join("/");
};

const directoriesOverlap = (left: string, right: string): boolean =>
  left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);

/** Literal directory prefixes can disprove overlap only when their paths are disjoint. */
export const directoryCouldMatchGlob = (
  directory: string,
  excludedDirectories: readonly string[],
  queryGlob: string,
  sourceGlob?: string,
): boolean => {
  const omitted = directory === "." ? "" : directory.replace(/\/+$/u, "");
  if (omitted !== "" && isExcludedDirectory(omitted, excludedDirectories)) return false;
  const prefix = literalDirectoryPrefix(queryGlob);
  if (prefix !== "" && isExcludedDirectory(prefix, excludedDirectories)) return false;
  const sourcePrefix = sourceGlob === undefined ? "" : literalDirectoryPrefix(sourceGlob);
  if (sourcePrefix !== "" && isExcludedDirectory(sourcePrefix, excludedDirectories)) return false;
  return (prefix === "" || omitted === "" || directoriesOverlap(omitted, prefix)) &&
    (sourcePrefix === "" || omitted === "" || directoriesOverlap(omitted, sourcePrefix)) &&
    (prefix === "" || sourcePrefix === "" || directoriesOverlap(prefix, sourcePrefix));
};
