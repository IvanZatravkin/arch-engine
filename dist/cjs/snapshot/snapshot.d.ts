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
export declare const withCapturedEvidence: (snapshot: Snapshot, evidence: CapturedEvidence) => Snapshot;
export declare const evidenceIdentity: (evidence: CapturedEvidence) => CaptureDigests;
export type UncapturedReason = 
/** Not selected by the capture predicate; the file exists and may be counted for existence. */
"not-selected" | "too-large" | "over-budget"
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
export declare const VIRTUAL_ROOT = "/__snapshot__";
/** Limits are the uncaptured entries that hide something a reader may need; exclusions are by design. */
export declare const snapshotLimits: (snapshot: SnapshotInput) => readonly UncapturedEntry[];
export declare const createSnapshot: (parts: Omit<Snapshot, "directories" | "fingerprint" | "links" | "root" | "uncaptured"> & {
    readonly directories?: Snapshot["directories"];
    readonly links?: Snapshot["links"];
    readonly root?: string;
    readonly uncaptured?: Snapshot["uncaptured"];
}) => Snapshot;
/** A snapshot made from files already in memory, such as a test fixture. */
export declare const snapshotFromFiles: (files: Readonly<Record<string, string>>, label?: string, root?: string) => Snapshot;
