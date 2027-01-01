/** Purpose: Safe guide-file path checks and atomic writes for `arch-engine owners`. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { Snapshot } from "../snapshot";

export const archLensFolder = (filePath: string): string | undefined =>
  filePath === "ARCHLENS.md" ? "." : filePath.endsWith("/ARCHLENS.md") ? filePath.slice(0, -"/ARCHLENS.md".length) : undefined;

export const archLensRelative = (folder: string): string => folder === "." ? "ARCHLENS.md" : `${folder}/ARCHLENS.md`;

const resolveSafeFolderPath = (root: string, folder: string): string => {
  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, folder, "ARCHLENS.md");
  if (target !== path.join(resolvedRoot, "ARCHLENS.md") && !target.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`Governed folder escapes root directory: ${folder}`);
  }
  return target;
};

const unsafeDirectorySegment = (resolvedRoot: string, folder: string): string | undefined => {
  const dirParts = folder === "." ? [] : folder.split("/").filter((part) => part.length > 0 && part !== ".");
  let current = resolvedRoot;
  for (const part of dirParts) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (stat === undefined) return undefined;
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return `Unsafe path segment ${path.relative(resolvedRoot, current)}: refusing to follow symlink or non-directory.`;
    }
  }
  return undefined;
};

export const checkUnsafeGuideTarget = (root: string | undefined, folder: string, relative: string, snapshot: Snapshot): string | undefined => {
  const skipped = snapshot.uncaptured.find((entry) => entry.path === relative || relative.startsWith(`${entry.path}/`));
  if (skipped !== undefined) return `${relative} was skipped by capture (${skipped.reason}); refusing to treat it as absent or clean.`;
  if (root === undefined) return undefined;
  let target: string;
  try {
    target = resolveSafeFolderPath(root, folder);
  } catch (error) {
    return (error as Error).message;
  }
  const segError = unsafeDirectorySegment(path.resolve(root), folder);
  if (segError !== undefined) return segError;
  const targetStat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (targetStat !== undefined) {
    if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
      return `Unsafe target ${relative}: refusing to replace symlink or non-regular file.`;
    }
    if (targetStat.nlink > 1) {
      return `Unsafe target ${relative}: refusing to replace hard-linked file (nlink=${String(targetStat.nlink)}).`;
    }
    if (snapshot.files[relative] === undefined) {
      return `Existing file ${relative} was not read during capture; refusing to replace it.`;
    }
  }
  return undefined;
};

const verifyTargetUnchanged = (target: string, relative: string, expected: string | undefined): number => {
  if (expected === undefined) {
    if (fs.lstatSync(target, { throwIfNoEntry: false }) !== undefined) {
      throw new Error(`Unsafe target ${relative}: file appeared during collection; refusing to overwrite.`);
    }
    return 0o644;
  }
  const fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error(`Unsafe target ${relative}: refusing to replace non-regular file.`);
    if (stat.nlink > 1) throw new Error(`Unsafe target ${relative}: refusing to replace hard-linked file (nlink=${String(stat.nlink)}).`);
    if (!fs.readFileSync(fd).equals(Buffer.from(expected, "utf8"))) {
      throw new Error(`Target ${relative} changed during collection; refusing to overwrite concurrent edits.`);
    }
    return stat.mode & 0o777;
  } finally {
    fs.closeSync(fd);
  }
};

export const writeGuideAtomically = (root: string, folder: string, relative: string, expected: string | undefined, next: string): void => {
  const resolvedRoot = path.resolve(root);
  const target = resolveSafeFolderPath(root, folder);
  const segError = unsafeDirectorySegment(resolvedRoot, folder);
  if (segError !== undefined) throw new Error(segError);
  const mode = verifyTargetUnchanged(target, relative, expected);
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const afterMkdirError = unsafeDirectorySegment(resolvedRoot, folder);
  if (afterMkdirError !== undefined) throw new Error(afterMkdirError);
  const temp = path.join(dir, `.${path.basename(target)}.${String(process.pid)}.${randomBytes(6).toString("hex")}.tmp`);
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW;
  const fd = fs.openSync(temp, flags, mode);
  let closed = false;
  let renamed = false;
  try {
    fs.writeFileSync(fd, next, "utf8");
    fs.closeSync(fd);
    closed = true;
    const preRenameError = unsafeDirectorySegment(resolvedRoot, folder);
    if (preRenameError !== undefined) throw new Error(preRenameError);
    verifyTargetUnchanged(target, relative, expected);
    fs.renameSync(temp, target);
    renamed = true;
  } finally {
    if (!closed) fs.closeSync(fd);
    if (!renamed) fs.unlinkSync(temp);
  }
};
