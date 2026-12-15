import { type CaptureOptions } from "./capture";
import { SnapshotFileSystem } from "./filesystem";
import { type Snapshot } from "./snapshot";
export declare const captureDirectory: (directory: string, label: string, options?: CaptureOptions) => Snapshot;
/** Capture a directory and expose its immutable contents through the query file-system interface in one call. */
export declare const captureDirectoryFileSystem: (directory: string, label: string, options?: CaptureOptions) => SnapshotFileSystem;
