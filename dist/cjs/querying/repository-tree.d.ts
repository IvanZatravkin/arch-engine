import { type FactQuery } from "./index";
interface RepositoryTreeQueryConfig {
    readonly excludeDirectory?: (directoryPath: string) => boolean;
    readonly id: string;
    readonly include: (filePath: string) => boolean;
}
interface RepositoryDirectoryFact {
    readonly childDirectories: readonly string[];
    readonly directSelectedFiles: readonly string[];
    readonly directoryPath: string;
    readonly selectedFiles: readonly string[];
}
export declare const createRepositoryTreeQuery: (config: RepositoryTreeQueryConfig) => FactQuery<RepositoryDirectoryFact>;
export type { RepositoryDirectoryFact, RepositoryTreeQueryConfig };
