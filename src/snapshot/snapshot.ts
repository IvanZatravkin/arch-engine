/** Purpose: Define the captured input every provider reads: one revision's text plus an inventory of what was not captured. */
import { createHash } from "node:crypto";
import { LANGUAGE_REGISTRY } from "../languages";
import type { CpuProfileCapture } from "./cpu-profile";
import type { GitHistoryCapture } from "./git-history";

export interface CapturedEvidence {
  readonly history?: GitHistoryCapture;
  readonly profile?: CpuProfileCapture;
}

export interface CaptureDigests {
  readonly history?: string;
  readonly profile?: string;
}

const copyEvidence = ({ history, profile }: CapturedEvidence): CapturedEvidence => Object.freeze({
  ...(history === undefined ? {} : { history: Object.freeze({
    base: history.base, head: history.head, pathPrefix: history.pathPrefix,
    commits: Object.freeze(history.commits.map(({ id, parent, nameStatus, numstat }) => Object.freeze({ id, parent, nameStatus, numstat }))),
  }) }),
  ...(profile === undefined ? {} : { profile: Object.freeze({
    revision: profile.revision, revisionBinding: profile.revisionBinding, profile: profile.profile, sourceRoot: profile.sourceRoot,
    maps: Object.freeze(profile.maps.map(({ script, text }) => Object.freeze({ script, text }))),
  }) }),
});

export const withCapturedEvidence = (snapshot: Snapshot, evidence: CapturedEvidence): Snapshot => ({
  ...snapshot, evidence: copyEvidence(evidence),
});

export const evidenceIdentity = (evidence: CapturedEvidence): CaptureDigests => {
  const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  return {
    ...(evidence.history === undefined ? {} : { history: digest(evidence.history) }),
    ...(evidence.profile === undefined ? {} : { profile: digest(evidence.profile) }),
  };
};

export type UncapturedReason =
  /** Not selected by the capture predicate; the file exists and may be counted for existence. */
  | "not-selected"
  | "too-large"
  | "over-budget"
  /** A symlink the capture did not follow: out of root, dangling or not a file. */
  | "symlink-not-followed"
  /** A directory the capture intentionally did not enter: `.git` and `node_modules`. */
  | "dependency-or-vcs-directory"
  /** A nested checkout or Git submodule whose contents are outside this snapshot. */
  | "nested-repository";

export interface UncapturedEntry {
  readonly path: string;
  readonly kind: "directory" | "file" | "symlink";
  readonly reason: UncapturedReason;
  readonly size?: number;
}

/** One revision. `files` and `links` are keyed by root-relative POSIX paths. */
export interface Snapshot {
  readonly label: string;
  readonly revision?: string;
  readonly source: "directory" | "git" | "memory";
  /** Absolute POSIX path the files are mounted at: the real directory for a directory capture, a fixed virtual root otherwise. */
  readonly root: string;
  readonly files: Readonly<Record<string, string>>;
  /** Directories present in the captured tree, including empty directories. */
  readonly directories: readonly string[];
  /** Followed in-root file symlinks: link path to the real file path. */
  readonly links: Readonly<Record<string, string>>;
  readonly uncaptured: readonly UncapturedEntry[];
  readonly fingerprint: string;
  readonly evidence?: CapturedEvidence;
}

/** Snapshot input accepted at public boundaries; older serialized snapshots predate the directory inventory. */
export type SnapshotInput = Snapshot | Omit<Snapshot, "directories">;

export type SnapshotIdentity = Pick<Snapshot, "fingerprint" | "label" | "revision" | "root" | "source"> & {
  readonly captureDigests?: CaptureDigests;
  readonly profileRevisionBinding?: CpuProfileCapture["revisionBinding"];
};

export const VIRTUAL_ROOT = "/__snapshot__";

const escapeExtension = (extension: string): string => extension.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const COLLECTED_SOURCE_EXTENSIONS = LANGUAGE_REGISTRY
  .filter(({ collector }) => collector !== "none")
  .flatMap(({ extensions }) => extensions.map((extension) => extension.slice(1)));
const SOURCE_PATH = new RegExp(`\\.(?:${COLLECTED_SOURCE_EXTENSIONS.map(escapeExtension).join("|")})$`, "iu");
const SPECIAL_MANIFEST_PATH = /(?:^|\/)wesl\.toml$/iu;

/** Limits are the uncaptured entries that hide something a reader may need; exclusions are by design. */
export const snapshotLimits = (snapshot: SnapshotInput): readonly UncapturedEntry[] =>
  snapshot.uncaptured.filter(({ kind, path: filePath, reason }) => reason !== "dependency-or-vcs-directory" &&
    (reason !== "not-selected" || kind === "directory" || kind === "symlink" || SOURCE_PATH.test(filePath) ||
      SPECIAL_MANIFEST_PATH.test(filePath)));

const fingerprintOf = (parts: Omit<Snapshot, "fingerprint">): string => {
  const hash = createHash("sha256");
  const add = (...values: readonly string[]) => values.forEach((value) => hash.update(`${value}\0`));
  for (const [filePath, text] of Object.entries(parts.files).sort(([left], [right]) => left.localeCompare(right))) add("f", filePath, text);
  for (const [linkPath, target] of Object.entries(parts.links).sort(([left], [right]) => left.localeCompare(right))) add("l", linkPath, target);
  for (const directory of [...parts.directories].sort()) add("d", directory);
  for (const entry of [...parts.uncaptured].sort((left, right) => left.path.localeCompare(right.path))) add("u", entry.path, entry.kind, entry.reason);
  return hash.digest("hex");
};

export const createSnapshot = (parts: Omit<Snapshot, "directories" | "fingerprint" | "links" | "root" | "uncaptured"> & {
  readonly directories?: Snapshot["directories"];
  readonly links?: Snapshot["links"];
  readonly root?: string;
  readonly uncaptured?: Snapshot["uncaptured"];
}): Snapshot => {
  const inferred = [...new Set([...Object.keys(parts.files), ...Object.keys(parts.links ?? {})]
    .flatMap((file) => {
      const directories: string[] = [];
      for (let parent = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ""; parent !== "";) {
        directories.push(parent);
        const separator = parent.lastIndexOf("/");
        parent = separator < 0 ? "" : parent.slice(0, separator);
      }
      return directories;
    }))];
  const complete = {
    ...parts, directories: [...new Set([...(parts.directories ?? []), ...inferred])].sort(), links: parts.links ?? {},
    root: parts.root ?? VIRTUAL_ROOT, uncaptured: parts.uncaptured ?? [],
  };
  const snapshot = { ...complete, fingerprint: fingerprintOf(complete) };
  return parts.evidence === undefined ? snapshot : withCapturedEvidence(snapshot, parts.evidence);
};

/** A snapshot made from files already in memory, such as a test fixture. */
export const snapshotFromFiles = (files: Readonly<Record<string, string>>, label = "memory", root?: string): Snapshot =>
  createSnapshot({ files, label, root, source: "memory" });
