/** Purpose: Select the source files a config's globs name, from the snapshot's file list. */
import path from "node:path";

import { LANGUAGE_REGISTRY, getLanguage } from "../languages";
import type { SnapshotFileSystem } from "../snapshot";

const escapeRegex = (value: string): string => value.replace(/[|\\{}()[\]^$+?.]/gu, "\\$&");
// TypeScript extensions stay case-sensitive for ts-morph compatibility; all other registered extensions match case-insensitively.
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

/** The directory a walk would start from: the literal prefix, or the nearest existing ancestor of it. */
const walkRoot = (files: SnapshotFileSystem, pattern: string): string => {
  const wildcard = pattern.search(/[?*{]/u);
  const prefix = (wildcard < 0 ? pattern : pattern.slice(0, wildcard)).replace(/\/$/u, "");
  if (wildcard < 0 && files.fileExists(files.absolute(prefix))) return path.posix.dirname(prefix) === "." ? "" : path.posix.dirname(prefix);
  let directory = prefix;
  while (directory !== "" && !files.directoryExists(files.absolute(directory))) {
    directory = path.posix.dirname(directory) === "." ? "" : path.posix.dirname(directory);
  }
  return directory;
};

/** A directory is excluded when it is, or lies under, one of the config's excluded directories. */
export const isExcludedDirectory = (directory: string, excludedDirectories: readonly string[]): boolean =>
  excludedDirectories.some((entry) => directory === entry || directory.startsWith(`${entry}/`));

const matchesPattern = (
  files: SnapshotFileSystem,
  pattern: string,
  excludedDirectories: readonly string[],
): ((filePath: string) => boolean) => {
  const matcher = globRegex(pattern);
  const root = walkRoot(files, pattern);
  return (filePath: string): boolean => {
    if (!matcher.test(filePath)) return false;
    for (let directory = path.posix.dirname(filePath); directory !== "." && directory !== root && directory !== ""; directory = path.posix.dirname(directory)) {
      if (isExcludedDirectory(directory, excludedDirectories)) return false;
    }
    return true;
  };
};

/** Captured files matching the pattern, outside excluded directories below the walk root. */
export const filesForPattern = (
  files: SnapshotFileSystem,
  pattern: string,
  excludedDirectories: readonly string[],
): string[] => {
  const matches = matchesPattern(files, pattern, excludedDirectories);
  return files.listFiles().filter((filePath) => files.text(filePath) !== undefined && matches(filePath));
};

/** Uncaptured files the same config globs and exclusions would have selected had they been captured. */
export const uncapturedForPatterns = (
  files: SnapshotFileSystem,
  patterns: readonly string[],
  excludedDirectories: readonly string[],
): string[] => {
  const matchers = patterns.map((pattern) => matchesPattern(files, pattern, excludedDirectories));
  return [...new Set(files.provenance.limits
    .filter(({ kind }) => kind !== "directory")
    .map(({ path: filePath }) => filePath)
    .filter((filePath) => matchers.some((matches) => matches(filePath))))].sort();
};
