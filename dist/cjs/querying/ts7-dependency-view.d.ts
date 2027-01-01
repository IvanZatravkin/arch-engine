import { type FileSystemCallbacks } from "typescript7/fs";
import type { SnapshotFileSystem } from "../snapshot";
export interface DependencyInputs {
    readonly callbacks: FileSystemCallbacks;
    readonly materialize: (name: string) => string | undefined;
    readonly pathOf: (name: string) => string | undefined;
}
export declare const dependencyInputs: (files: SnapshotFileSystem, captured: ReadonlyMap<string, string>, libraries: ReadonlyMap<string, string>, closed: FileSystemCallbacks) => DependencyInputs;
