import type { SnapshotFileSystem } from "../snapshot";
export declare const globRegex: (pattern: string) => RegExp;
export declare const SOURCE_GLOB = "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}";
export declare const isSourceFile: (filePath: string) => boolean;
/** A directory is excluded when it is, or lies under, one of the config's excluded directories. */
export declare const isExcludedDirectory: (directory: string, excludedDirectories: readonly string[]) => boolean;
/** Captured files matching the pattern, outside excluded directories below the walk root. */
export declare const filesForPattern: (files: SnapshotFileSystem, pattern: string, excludedDirectories: readonly string[]) => string[];
/** Uncaptured files the same config globs and exclusions would have selected had they been captured. */
export declare const uncapturedForPatterns: (files: SnapshotFileSystem, patterns: readonly string[], excludedDirectories: readonly string[]) => string[];
