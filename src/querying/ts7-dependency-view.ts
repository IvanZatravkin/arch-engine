/** Purpose: Admit installed type inputs through the snapshot's dependency view only. */
import path from "node:path";
import { serverFS, type FileSystemCallbacks, type FileSystemEntries } from "typescript7/fs";

import type { SnapshotFileSystem } from "../snapshot";

export interface DependencyInputs {
  readonly callbacks: FileSystemCallbacks;
  readonly materialize: (name: string) => string | undefined;
  readonly pathOf: (name: string) => string | undefined;
}

const memo = <T>(load: (name: string) => T) => {
  const entries = new Map<string, T>();
  return (name: string): T => {
    if (!entries.has(name)) entries.set(name, load(name));
    return entries.get(name)!;
  };
};

export const dependencyInputs = (
  files: SnapshotFileSystem, captured: ReadonlyMap<string, string>, libraries: ReadonlyMap<string, string>,
  closed: FileSystemCallbacks,
): DependencyInputs => {
  const aliases = new Map<string, string>();
  const materialized = new Map<string, string>();
  const isPackagePath = (file: string) => file.split(path.sep).includes("node_modules");
  const logicalPath = (name: string): string | undefined => {
    const normalized = path.resolve(name);
    if (captured.has(normalized) || libraries.has(normalized)) return undefined;
    // Only a realpath observed through a package lookup can authorize a path in a separate store.
    for (let parent = normalized; ; parent = path.dirname(parent)) {
      const alias = aliases.get(parent);
      if (alias !== undefined) return path.join(alias, path.relative(parent, normalized));
      if (parent === path.dirname(parent)) break;
    }
    return isPackagePath(normalized) ? normalized : undefined;
  };
  const fileExists = memo((name) => files.fileExists(name));
  const directoryExists = memo((name) => files.directoryExists(name));
  const readFile = memo((name) => files.readFile(name));
  const entries = memo((name): FileSystemEntries => {
    const children = directoryExists(name) ? files.readDirectory(name) : [];
    return {
      files: children.filter((entry) => !entry.isDirectory).map((entry) => entry.name),
      directories: children.filter((entry) => entry.isDirectory).map((entry) => entry.name),
      symlinks: undefined,
    };
  });
  const realpath = memo((logical) => {
    const real = files.realpath(logical);
    if (real !== logical && (fileExists(logical) || directoryExists(logical))) {
      if (captured.has(real) || libraries.has(real)) throw new Error(`Installed input conflicts with captured bytes: ${logical}`);
      aliases.set(real, logical);
      // The compiler may only request realpath for the entry file. Its imports still need the package directory.
      const parent = path.dirname(logical);
      if (fileExists(logical) && directoryExists(parent) && files.realpath(parent) === path.dirname(real)) {
        aliases.set(path.dirname(real), parent);
      }
    }
    return real;
  });
  const materialize = (name: string): string | undefined => {
    const logical = logicalPath(name);
    if (!logical || !fileExists(logical) || readFile(logical) === undefined) return undefined;
    materialized.set(name, logical);
    return logical;
  };
  const callbacks: FileSystemCallbacks = {
    ...closed,
    fileExists(name) {
      const logical = logicalPath(name);
      return logical ? fileExists(logical) : captured.has(name);
    },
    directoryExists(name) {
      const logical = logicalPath(name);
      return logical ? directoryExists(logical) : typeof closed.directoryExists === "function" && closed.directoryExists(name);
    },
    getAccessibleEntries(name) {
      const logical = logicalPath(name);
      if (logical) return entries(logical);
      return typeof closed.getAccessibleEntries === "function" ? closed.getAccessibleEntries(name) : closed.getAccessibleEntries;
    },
    readFile(name) {
      const logical = materialize(name);
      return logical ? readFile(logical) : captured.get(name);
    },
    realpath(name) {
      const logical = logicalPath(name);
      return logical ? realpath(logical) : serverFS.identity;
    },
  };
  const pathOf = (name: string): string | undefined => {
    const logical = materialized.get(name);
    if (logical === undefined) return undefined;
    // A dependency may be hoisted above the capture root. Do not publish its installation directory.
    const parts = logical.split(path.sep);
    return files.relative(logical) ?? parts.slice(parts.lastIndexOf("node_modules")).join("/");
  };
  return { callbacks, materialize, pathOf };
};
