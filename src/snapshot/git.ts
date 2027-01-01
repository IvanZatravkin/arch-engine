/** Purpose: Capture one revision from Git objects: no checkout, no hooks, no network. */
import { execFileSync } from "node:child_process";
import path from "node:path";

import { captureTier, excludedDirectory, planCapture, type CaptureOptions, type CaptureTier } from "./capture";
import { createSnapshot, type Snapshot, type UncapturedEntry } from "./snapshot";

export const runGitCapture = (
  repository: string,
  args: readonly string[],
  options: { readonly input?: string; readonly maxBuffer?: number; readonly timeout?: number } = {},
): Buffer =>
  execFileSync("git", [
    "-c", "core.fsmonitor=false",
    "-c", "core.hooksPath=/dev/null",
    "-c", "gc.auto=0",
    "-c", "maintenance.auto=false",
    "-C", repository,
    ...args,
  ], {
    encoding: undefined,
    env: {
      ...process.env,
      GIT_ALLOW_PROTOCOL: "",
      GIT_NO_LAZY_FETCH: "1",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_TERMINAL_PROMPT: "0",
    },
    input: options.input,
    maxBuffer: options.maxBuffer ?? 1024 * 1024 * 1024,
    timeout: options.timeout ?? 120_000,
  });

const git = (repository: string, args: readonly string[], input?: string): Buffer =>
  runGitCapture(repository, args, { input });

interface TreeEntry {
  readonly mode: string;
  readonly oid: string;
  readonly path: string;
  readonly size: number;
  readonly type: string;
}

const readBlobs = (repository: string, entries: readonly TreeEntry[]): Map<string, string> => {
  const texts = new Map<string, string>();
  if (entries.length === 0) return texts;
  const output = git(repository, ["cat-file", "--batch"], `${entries.map(({ oid }) => oid).join("\n")}\n`);
  let position = 0;
  for (const entry of entries) {
    const end = output.indexOf(10, position);
    const [oid, type, size] = output.subarray(position, end).toString().split(" ");
    if (oid !== entry.oid || type !== "blob" || Number(size) !== entry.size) throw new Error(`Unexpected Git object for ${entry.path}`);
    position = end + 1;
    texts.set(entry.path, output.subarray(position, position + entry.size).toString("utf8"));
    position += entry.size + 1;
  }
  return texts;
};

export const captureGit = (repository: string, revision: string, options: CaptureOptions = {}): Snapshot => {
  if (revision.startsWith("-") || /[\0-\x1f]/u.test(revision)) throw new Error("Invalid Git revision");
  const commit = git(repository, ["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`]).toString().trim();
  const entries: TreeEntry[] = git(repository, ["ls-tree", "-r", "-z", "-l", commit]).toString().split("\0").filter(Boolean).map((record) => {
    const tab = record.indexOf("\t");
    const [mode, type, oid, size] = record.slice(0, tab).trim().split(/\s+/u);
    return { mode, oid, path: record.slice(tab + 1), size: Number(size), type };
  });
  if (entries.some(({ size, type }) => type === "blob" && !Number.isFinite(size))) {
    throw new Error("A Git blob is missing locally. Fetch required objects yourself; automatic fetching is disabled.");
  }
  const uncaptured: UncapturedEntry[] = [];
  const excluded = new Set<string>();
  const regular = new Map<string, TreeEntry>();
  const candidates: (TreeEntry & { readonly tier: CaptureTier })[] = [];
  const symlinks: { readonly entry: TreeEntry; readonly tier: CaptureTier }[] = [];
  for (const entry of entries) {
    const directory = excludedDirectory(entry.path);
    if (directory !== undefined) {
      if (!excluded.has(directory)) uncaptured.push({ kind: "directory", path: directory, reason: "dependency-or-vcs-directory" });
      excluded.add(directory);
    } else if (entry.mode === "160000") uncaptured.push({ kind: "directory", path: entry.path, reason: "nested-repository" });
    else if (entry.type !== "blob") uncaptured.push({ kind: "directory", path: entry.path, reason: "not-selected" });
    else if (entry.mode === "120000") {
      const tier = captureTier(entry.path, options);
      if (tier === 3) uncaptured.push({ kind: "symlink", path: entry.path, reason: "not-selected" });
      else symlinks.push({ entry, tier });
    } else {
      regular.set(entry.path, entry);
      const tier = captureTier(entry.path, options);
      if (tier === 3) uncaptured.push({ kind: "file", path: entry.path, reason: "not-selected", size: entry.size });
      else candidates.push({ ...entry, tier });
    }
  }
  const links: Record<string, string> = Object.create(null);
  const linkTexts = readBlobs(repository, symlinks.map(({ entry }) => entry));
  for (const { entry, tier } of symlinks) {
    const linkTarget = linkTexts.get(entry.path) ?? "";
    const target = path.posix.join(path.posix.dirname(entry.path), linkTarget);
    if (target === ".." || target.startsWith("../") || path.posix.isAbsolute(linkTarget) || !regular.has(target)) {
      if (options.strict) throw new Error(`Snapshot limit (symlink-not-followed): ${entry.path}`);
      uncaptured.push({ kind: "symlink", path: entry.path, reason: "symlink-not-followed" });
    } else {
      links[entry.path] = target;
      candidates.push({ ...regular.get(target)!, path: entry.path, tier });
    }
  }
  candidates.sort((left, right) => left.path.localeCompare(right.path));
  const plan = planCapture(candidates.map(({ path: entry, size, tier }) => ({ path: entry, size, tier })), options);
  for (const entry of plan.skipped) uncaptured.push(entry);
  const selected = candidates.filter(({ path: entry }) => plan.read.has(entry));
  const files: Record<string, string> = Object.create(null);
  for (const [filePath, text] of readBlobs(repository, selected)) files[filePath] = text;
  return createSnapshot({ files, label: revision, links, revision: commit, source: "git", uncaptured });
};
