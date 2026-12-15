/** Purpose: Expose language-neutral directory shape for consumer-selected repository files. */
import path from "node:path";

import { defineFactKey, type FactQuery } from "./index";
import { repositoryFiles } from "./repository-files";

import type { SnapshotFileSystem } from "../snapshot";

interface RepositoryTreeQueryConfig {
  readonly excludeDirectory?: (directoryPath: string) => boolean;
  readonly id: string;
  readonly include: (filePath: string) => boolean;
}

interface RepositoryDirectoryFact {
  readonly childDirectories: readonly string[];
  readonly directSelectedFiles: readonly string[];
  readonly directoryPath: string;
  readonly selectedFiles: readonly string[];
}

interface DirectoryState {
  readonly childDirectories: Set<string>;
  readonly directSelectedFiles: Set<string>;
  readonly selectedFiles: Set<string>;
}

const stateFor = (states: Map<string, DirectoryState>, directoryPath: string): DirectoryState => {
  const state = states.get(directoryPath) ?? {
    childDirectories: new Set<string>(),
    directSelectedFiles: new Set<string>(),
    selectedFiles: new Set<string>(),
  };
  states.set(directoryPath, state);
  return state;
};

const normalizeRoot = (sourceRoot: string): string =>
  sourceRoot.split(path.sep).join(path.posix.sep).replace(/\/$/u, "") || ".";

const isWithin = (filePath: string, sourceRoot: string): boolean =>
  sourceRoot === "." || filePath === sourceRoot || filePath.startsWith(`${sourceRoot}/`);

const collectDirectories = (
  files: SnapshotFileSystem,
  sourceRoots: readonly string[],
  config: RepositoryTreeQueryConfig,
): readonly RepositoryDirectoryFact[] => {
  if (sourceRoots.length === 0 || sourceRoots.some((root) => root.trim().length === 0)) {
    throw new Error("Repository-tree query requires non-empty source roots.");
  }
  const roots = sourceRoots.map(normalizeRoot);
  for (const sourceRoot of roots) {
    if (!files.directoryExists(path.resolve(files.root, sourceRoot))) {
      throw new Error(`Repository-tree source root is not a directory: ${sourceRoot}`);
    }
  }

  const states = new Map<string, DirectoryState>();
  for (const sourceRoot of roots) stateFor(states, sourceRoot);
  for (const filePath of repositoryFiles(files, config.excludeDirectory).filter(config.include)) {
    const sourceRoot = roots.filter((root) => isWithin(filePath, root))
      .sort((left, right) => right.length - left.length)[0];
    if (sourceRoot === undefined) continue;
    let directory = path.posix.dirname(filePath);
    stateFor(states, directory).directSelectedFiles.add(filePath);
    while (true) {
      stateFor(states, directory).selectedFiles.add(filePath);
      if (directory === sourceRoot) break;
      const parent = path.posix.dirname(directory);
      stateFor(states, parent).childDirectories.add(directory);
      directory = parent;
    }
  }
  return [...states.entries()].map(([directoryPath, state]) => ({
    childDirectories: [...state.childDirectories].sort(),
    directSelectedFiles: [...state.directSelectedFiles].sort(),
    directoryPath,
    selectedFiles: [...state.selectedFiles].sort(),
  })).sort((left, right) => left.directoryPath.localeCompare(right.directoryPath));
};

export const createRepositoryTreeQuery = (
  config: RepositoryTreeQueryConfig,
): FactQuery<RepositoryDirectoryFact> => {
  if (config.id.trim().length === 0) throw new Error("Repository-tree query id must be non-empty.");
  return {
    collect: ({ files, sourceRoots }) => collectDirectories(files, sourceRoots, config),
    key: defineFactKey<RepositoryDirectoryFact>(config.id),
  };
};

export type { RepositoryDirectoryFact, RepositoryTreeQueryConfig };
