/** Purpose: Expose consumer-selected repository file metrics without policy verdicts. */
import path from "node:path";

import { isRepositoryFilePath } from "./isRepositoryFilePath";
import { RepositoryFileMetrics } from "./RepositoryFileMetrics";

import { defineFactKey, type FactQuery } from "./index";

import type { SnapshotFileSystem } from "../snapshot";

interface RepositoryFileQueryConfig {
  readonly excludeDirectory?: (directoryPath: string) => boolean;
  readonly id: string;
  readonly include: (filePath: string) => boolean;
}

interface RepositoryFileFact {
  readonly characterCount: number;
  readonly filePath: string;
  readonly lineCount: number;
}

const defaultExcludeDirectory = (directory: string): boolean => !isRepositoryFilePath(directory);

const isExcludedDirectoryPath = (
  directory: string,
  excludeDirectory: (directoryPath: string) => boolean = defaultExcludeDirectory,
  cache?: Map<string, boolean>,
): boolean => {
  if (directory === "" || directory === ".") return false;
  const known = cache?.get(directory);
  if (known !== undefined) return known;
  const result = isExcludedDirectoryPath(path.posix.dirname(directory), excludeDirectory, cache) ||
    excludeDirectory(directory);
  cache?.set(directory, result);
  return result;
};

/** Existing files in path order, skipping directories the consumer excludes. Followed symlinks appear under their link path. */
const repositoryFiles = (
  files: SnapshotFileSystem,
  excludeDirectory: (directoryPath: string) => boolean = defaultExcludeDirectory,
): string[] => {
  const excluded = new Map<string, boolean>();
  return files.listFiles().filter((filePath) => !isExcludedDirectoryPath(path.posix.dirname(filePath), excludeDirectory, excluded));
};

const limitedPaths = (files: SnapshotFileSystem): ReadonlySet<string> => new Set(files.provenance.limits
  .filter(({ reason }) => reason === "too-large" || reason === "over-budget")
  .map(({ path: limited }) => limited));

export const createRepositoryFileQuery = (
  config: RepositoryFileQueryConfig,
): FactQuery<RepositoryFileFact> => {
  if (config.id.trim().length === 0) throw new Error("Repository file query id must be non-empty.");
  const captures = (filePath: string): boolean =>
    !isExcludedDirectoryPath(path.posix.dirname(filePath), config.excludeDirectory) && config.include(filePath);
  return {
    // A file the capture left out for size is already in `provenance.limits`; one never selected is a configuration error.
    collect: ({ files }) => repositoryFiles(files, config.excludeDirectory)
      .filter(config.include)
      .filter((filePath) => files.text(filePath) !== undefined || !limitedPaths(files).has(filePath))
      .map((filePath) => {
        const text = files.text(filePath);
        if (text === undefined) throw new Error(`Repository file was not captured: ${filePath}`);
        const metrics = new RepositoryFileMetrics(filePath);
        metrics.write(text);
        return metrics.fact;
      }),
    captures,
    key: defineFactKey<RepositoryFileFact>(config.id),
  };
};

export type { RepositoryFileFact, RepositoryFileQueryConfig };
export { repositoryFiles };
