/** Purpose: Close both compiler and configuration reads over the same selected snapshot. */
import path from "node:path";
import { serverFS, type FileSystemCallbacks, type FileSystemEntries } from "typescript7/fs";
import { ScriptTarget, type RawCompilerOptions } from "typescript7/sync";

import type { Ts7HostInput } from "./ts7-host";

export const capturedBytes = (
  { files, supportPaths, declarationPaths, sourceModules }: Ts7HostInput, libraries: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> => {
  const bytes = new Map<string, string>();
  const explicit = new Set([...supportPaths, ...declarationPaths, ...sourceModules.map(({ filePath }) => filePath)]
    .map((file) => path.resolve(files.root, file)));
  const installed = files.provenance.dependencyTypes === "installed";
  for (const file of files.listFiles()) {
    const absolute = path.resolve(files.root, file);
    if (files.relative(absolute) !== file) continue;
    if (libraries.has(absolute)) throw new Error(`Captured file conflicts with a pinned TypeScript library: ${file}`);
    if (!installed && file.split("/").includes("node_modules") && !explicit.has(absolute)) continue;
    // text() reads captured bytes. readFile() can delegate to the installed dependency view.
    const link = files.snapshot.links[file];
    const text = files.text(file) ?? (link === undefined ? undefined : files.text(link));
    if (text !== undefined) bytes.set(absolute, text.replace(/^\uFEFF/u, ""));
  }
  return bytes;
};

const emptyEntries = (): FileSystemEntries => ({ directories: [], files: [], symlinks: undefined });

/** Config parsing is an API operation outside a program snapshot and needs its own closed host. */
export const closedFileSystem = (bytes: ReadonlyMap<string, string>): FileSystemCallbacks => {
  const directories = new Map<string, FileSystemEntries>();
  for (const file of bytes.keys()) {
    let child = file;
    for (;;) {
      const parent = path.dirname(child);
      if (child === parent) break;
      const entries = directories.get(parent);
      const listing = entries ?? emptyEntries();
      (child === file ? listing.files : listing.directories).push(path.basename(child));
      if (entries !== undefined) break;
      directories.set(parent, listing);
      child = parent;
    }
  }
  return {
    directoryExists: (directory) => directories.has(directory),
    fileExists: (file) => bytes.has(file),
    getAccessibleEntries: (directory) => directories.get(directory) ?? emptyEntries(),
    readFile: (file) => bytes.get(file),
    realpath: serverFS.identity,
    stat: serverFS.fakeStat,
    writeFile: serverFS.error,
    removeFile: serverFS.error,
  };
};

const targetLibrary = (target: ScriptTarget): string => {
  if (target === ScriptTarget.ES2015) return "lib.es6.d.ts";
  if (target === ScriptTarget.ESNext) return "lib.esnext.full.d.ts";
  if (target >= ScriptTarget.ES2016 && target <= ScriptTarget.ES2026) {
    return `lib.es${2016 + target - ScriptTarget.ES2016}.full.d.ts`;
  }
  return "lib.d.ts";
};

/** noLib prevents implicit OS library reads. Include the pinned transitive references as explicit roots. */
export const libraryRoots = (
  options: RawCompilerOptions, libraries: ReadonlyMap<string, string>, defaultLibPath: string,
): string[] => {
  if (options.noLib) return [];
  const directory = path.dirname(defaultLibPath);
  const selected = new Set<string>();
  const append = (name: string): void => {
    const normalized = name.toLowerCase();
    const file = path.join(directory, normalized.endsWith(".d.ts") ? normalized : `lib.${normalized}.d.ts`);
    if (selected.has(file)) return;
    const text = libraries.get(file);
    if (text === undefined) throw new Error(`Unavailable pinned TypeScript library: ${name}`);
    selected.add(file);
    for (const match of text.matchAll(/^\/\/\/\s*<reference\s+lib=["']([^"']+)["']/gmu)) append(match[1]!);
  };
  for (const name of options.lib ?? [targetLibrary(options.target ?? ScriptTarget.ESNext)]) append(name);
  return [...selected];
};
