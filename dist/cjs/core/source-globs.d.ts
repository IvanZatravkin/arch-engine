import type { SnapshotFileSystem } from "../snapshot";
export declare const globRegex: (pattern: string) => RegExp;
export declare const SOURCE_GLOB: string;
export declare const isSourceFile: (filePath: string) => boolean;
/** A path is excluded when it is, or lies under, one of the config's excluded directories. */
export declare const isExcludedDirectory: (directory: string, excludedDirectories: readonly string[]) => boolean;
/** Captured files matching the pattern outside excluded directories. */
export declare const filesForPattern: (files: SnapshotFileSystem, pattern: string, excludedDirectories: readonly string[]) => string[];
/** Uncaptured files the same config globs and exclusions would have selected had they been captured. */
export declare const uncapturedForPatterns: (files: SnapshotFileSystem, patterns: readonly string[], excludedDirectories: readonly string[]) => string[];
/** Expand brace alternations; returns undefined when expansion is too complex or unbalanced to disprove safely. */
export declare const expandGlobBraces: (pattern: string) => readonly string[] | undefined;
/** Bumped when source/exclusion selection semantics change so stale cached stores miss. */
export declare const SOURCE_SELECTION_VERSION = 2;
export declare const literalDirectoryPrefix: (glob: string) => string;
/** Literal directory prefixes can disprove overlap only when their paths are disjoint. */
export declare const directoryCouldMatchGlob: (directory: string, excludedDirectories: readonly string[], queryGlob: string, sourceGlob?: string) => boolean;
