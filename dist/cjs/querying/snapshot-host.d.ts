/** Purpose: Give ts-morph a read-only file system backed by a snapshot, so a Project never reads the disk. */
import { type FileSystemHost } from "ts-morph";
import type { SnapshotFileSystem } from "../snapshot";
export declare const snapshotFileSystemHost: (files: SnapshotFileSystem) => FileSystemHost;
