/** Purpose: Capture a directory tree once, read-only, following only safe in-root file symlinks. */
import fs from "node:fs";
import path from "node:path";

import { captureTier, excludedDirectory, planCapture, type CaptureOptions, type CaptureTier } from "./capture";
import { SnapshotFileSystem } from "./filesystem";
import { createSnapshot, type Snapshot, type UncapturedEntry } from "./snapshot";

const relativeOf = (root: string, absolutePath: string): string => path.relative(root, absolutePath).split(path.sep).join("/");

/** A dangling symlink is an observation, not a failure: the walk lists what is there. */
const realTarget = (absolutePath: string): string | undefined => {
  try {
    return fs.realpathSync(absolutePath);
  } catch {
    return undefined;
  }
};

/** Reject symlinks whose link hops traverse an excluded directory even if the canonical target is a literal file outside it. */
const crossesExcludedOrEscapes = (root: string, startAbsolute: string, startRelative: string): boolean => {
  let currentAbsolute = startAbsolute;
  let currentRelative = startRelative;
  const seen = new Set<string>();
  while (!seen.has(currentAbsolute)) {
    seen.add(currentAbsolute);
    let raw: string;
    try {
      if (!fs.lstatSync(currentAbsolute).isSymbolicLink()) return false;
      raw = fs.readlinkSync(currentAbsolute);
    } catch {
      return true;
    }
    const normalized = raw.split(path.sep).join("/");
    const nextRelative = path.posix.isAbsolute(normalized)
      ? relativeOf(root, normalized)
      : path.posix.normalize(path.posix.join(path.posix.dirname(currentRelative), normalized));
    if (excludedDirectory(nextRelative) !== undefined) return true;
    if (nextRelative === ".." || nextRelative.startsWith("../")) return !path.posix.isAbsolute(normalized);
    currentRelative = nextRelative;
    currentAbsolute = path.join(root, nextRelative);
  }
  return true;
};

export const captureDirectory = (directory: string, label: string, options: CaptureOptions = {}): Snapshot => {
  const root = fs.realpathSync(directory).split(path.sep).join("/");
  const found: { path: string; size: number; source: string; tier: CaptureTier }[] = [];
  const admitted = new Set<string>();
  const candidates: { path: string; target: string; targetRelative: string; tier: CaptureTier }[] = [];
  const directories: string[] = [];
  const links: Record<string, string> = Object.create(null);
  const uncaptured: UncapturedEntry[] = [];
  const skipLink = (relative: string) => {
    if (options.strict) throw new Error(`Snapshot limit (symlink-not-followed): ${relative}`);
    uncaptured.push({ kind: "symlink", path: relative, reason: "symlink-not-followed" });
  };
  const visit = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const absolutePath = path.join(current, entry.name);
      const relative = relativeOf(root, absolutePath);
      if (excludedDirectory(relative) === relative) {
        uncaptured.push({ kind: "directory", path: relative, reason: "dependency-or-vcs-directory" });
        continue;
      }
      if (entry.isDirectory()) {
        // A directory with its own `.git` is another repository, such as a worktree: not part of this revision.
        if (fs.existsSync(path.join(absolutePath, ".git"))) uncaptured.push({ kind: "directory", path: relative, reason: "nested-repository" });
        else {
          directories.push(relative);
          visit(absolutePath);
        }
        continue;
      }
      if (entry.isSymbolicLink()) {
        const tier = captureTier(relative, options);
        if (tier === 3) {
          uncaptured.push({ kind: "symlink", path: relative, reason: "not-selected" });
          continue;
        }
        const target = crossesExcludedOrEscapes(root, absolutePath, relative) ? undefined : realTarget(absolutePath);
        const targetRelative = target === undefined ? undefined : relativeOf(root, target);
        if (target === undefined || targetRelative === undefined || targetRelative === ".." || targetRelative.startsWith("../") ||
          excludedDirectory(targetRelative) !== undefined || !fs.statSync(target).isFile()) {
          skipLink(relative);
          continue;
        }
        candidates.push({ path: relative, target, targetRelative, tier });
        continue;
      }
      if (!entry.isFile()) continue;
      admitted.add(relative);
      const size = fs.statSync(absolutePath).size;
      const tier = captureTier(relative, options);
      if (tier === 3) uncaptured.push({ kind: "file", path: relative, reason: "not-selected", size });
      else found.push({ path: relative, size, source: absolutePath, tier });
    }
  };
  visit(root);
  for (const { path: relative, target, targetRelative, tier } of candidates) {
    if (!admitted.has(targetRelative)) {
      skipLink(relative);
      continue;
    }
    links[relative] = targetRelative;
    found.push({ path: relative, size: fs.statSync(target).size, source: target, tier });
  }
  const plan = planCapture(found, options);
  const files: Record<string, string> = Object.create(null);
  for (const { path: relative, source } of found.sort((left, right) => left.path.localeCompare(right.path))) {
    if (plan.read.has(relative)) files[relative] = fs.readFileSync(source, "utf8");
  }
  for (const entry of plan.skipped) uncaptured.push(entry);
  return createSnapshot({ directories, files, label, links, root, source: "directory", uncaptured });
};

/** Capture a directory and expose its immutable contents through the query file-system interface in one call. */
export const captureDirectoryFileSystem = (directory: string, label: string, options: CaptureOptions = {}): SnapshotFileSystem =>
  new SnapshotFileSystem(captureDirectory(directory, label, options));
