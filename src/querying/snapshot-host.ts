/** Purpose: Give ts-morph a read-only file system backed by a snapshot, so a Project never reads the disk. */
import { InMemoryFileSystemHost, type FileSystemHost, type RuntimeDirEntry } from "ts-morph";

import type { SnapshotFileSystem } from "../snapshot";

const readOnly = (): never => {
  throw new Error("A snapshot file system is read-only.");
};

// ts-morph does not export its FileNotFoundError class, so the error comes from an empty in-memory host.
const missingFileHost = new InMemoryFileSystemHost();

const throwFileNotFound = (file: string): never => {
  missingFileHost.readFileSync(file);
  throw Object.assign(new Error(`File not found in snapshot: ${file}`), { code: "ENOENT" });
};

export const snapshotFileSystemHost = (files: SnapshotFileSystem): FileSystemHost => ({
  copy: readOnly,
  copySync: readOnly,
  delete: readOnly,
  deleteSync: readOnly,
  directoryExists: async (directory) => files.directoryExists(directory),
  directoryExistsSync: (directory) => files.directoryExists(directory),
  fileExists: async (file) => files.fileExists(file),
  fileExistsSync: (file) => files.fileExists(file),
  getCurrentDirectory: () => files.root,
  glob: readOnly,
  globSync: readOnly,
  isCaseSensitive: () => true,
  mkdir: readOnly,
  mkdirSync: readOnly,
  move: readOnly,
  moveSync: readOnly,
  readDirSync: (directory): RuntimeDirEntry[] => files.readDirectory(directory).map(({ isDirectory, name }) => ({
    isDirectory, isFile: !isDirectory, isSymlink: false, name: `${directory.replace(/\/$/u, "")}/${name}`,
  })),
  readFile: async (file) => snapshotFileSystemHost(files).readFileSync(file),
  readFileSync: (file) => {
    const text = files.readFile(file);
    // ts-morph's readFileIfExistsSync only swallows its own FileNotFoundError; that class also carries code "ENOENT".
    if (text === undefined) return throwFileNotFound(file);
    return text;
  },
  realpathSync: (file) => files.realpath(file),
  writeFile: readOnly,
  writeFileSync: readOnly,
});
