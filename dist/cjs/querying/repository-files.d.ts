import { type FactQuery } from "./index";
import type { SnapshotFileSystem } from "../snapshot";
interface RepositoryFileQueryConfig {
    readonly excludeDirectory?: (directoryPath: string) => boolean;
    readonly id: string;
    readonly include: (filePath: string) => boolean;
}
interface RepositoryFileFact {
    readonly characterCount: number;
    readonly filePath: string;
    readonly lineCount: number;
}
/** Existing files in path order, skipping directories the consumer excludes. Followed symlinks appear under their link path. */
declare const repositoryFiles: (files: SnapshotFileSystem, excludeDirectory?: (directoryPath: string) => boolean) => string[];
export declare const createRepositoryFileQuery: (config: RepositoryFileQueryConfig) => FactQuery<RepositoryFileFact>;
export type { RepositoryFileFact, RepositoryFileQueryConfig };
export { repositoryFiles };
