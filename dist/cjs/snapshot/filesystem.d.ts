import { type Snapshot, type SnapshotIdentity, type SnapshotInput, type UncapturedEntry } from "./snapshot";
/** Read-only access to installed packages. The core never touches disk; a host adapter supplies this. */
export interface DependencyView {
    directoryExists(absolutePath: string): boolean;
    fileExists(absolutePath: string): boolean;
    readDirectory(absolutePath: string): readonly {
        readonly name: string;
        readonly isDirectory: boolean;
    }[];
    readFile(absolutePath: string): string | undefined;
    realpath(absolutePath: string): string;
}
/** What every fact read through a catalog inherits: its snapshot, the dependency mode that ran, and what the capture hid. */
export interface FactProvenance {
    readonly dependencyTypes: "installed" | "off";
    readonly limits: readonly UncapturedEntry[];
    readonly snapshot: SnapshotIdentity;
}
export interface DirectoryEntry {
    readonly name: string;
    readonly isDirectory: boolean;
}
export declare class SnapshotFileSystem {
    private readonly dependencies?;
    private readonly present;
    private readonly children;
    readonly snapshot: Snapshot;
    private readonly captureDigests?;
    constructor(snapshot: SnapshotInput, dependencies?: DependencyView | undefined);
    get root(): string;
    get provenance(): FactProvenance;
    /** Root-relative POSIX path, "" for the root, undefined outside it. */
    relative(absolutePath: string): string | undefined;
    absolute(relativePath: string): string;
    /** Existing files, captured or not, in path order. */
    listFiles(): readonly string[];
    /** The captured text of a root-relative path, as the file system read it. */
    text(relativePath: string): string | undefined;
    private viaDependencies;
    fileExists(absolutePath: string): boolean;
    directoryExists(absolutePath: string): boolean;
    /** A file or directory exists. */
    exists(absolutePath: string): boolean;
    readFile(absolutePath: string): string | undefined;
    readDirectory(absolutePath: string): readonly DirectoryEntry[];
    /** Followed symlinks resolve to their real file; everything else is its own real path. */
    realpath(absolutePath: string): string;
}
