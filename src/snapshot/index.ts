/** Purpose: Expose captured input: the snapshot, its read-only file system and the host adapters that take it. */
export { defaultCapture, defaultExcluded, planCapture, type CaptureOptions } from "./capture";
export { installedDependencyTypes } from "./dependency-types";
export { captureDirectory, captureDirectoryFileSystem } from "./directory";
export { SnapshotFileSystem, type DependencyView, type DirectoryEntry, type FactProvenance } from "./filesystem";
export { captureGit } from "./git";
export { captureGitHistory, type GitHistoryCapture } from "./git-history";
export { captureCpuProfile, type CpuProfileCapture, type CpuProfileInput } from "./cpu-profile";
export { createSnapshot, snapshotFromFiles, snapshotLimits, withCapturedEvidence, VIRTUAL_ROOT } from "./snapshot";
export type { CaptureDigests, CapturedEvidence, Snapshot, SnapshotIdentity, SnapshotInput, UncapturedEntry, UncapturedReason } from "./snapshot";
export { assertCacheDirectoryOutsideRoots, diskStoreCache, storeCacheFileName } from "./store-cache";
