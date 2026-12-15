/** Purpose: Count decoded text chunks without retaining the whole repository file. */
import type { RepositoryFileFact } from "./repository-files";
export declare class RepositoryFileMetrics {
    private readonly filePath;
    private characterCount;
    private newlineCount;
    private lastCharacter;
    constructor(filePath: string);
    get fact(): RepositoryFileFact;
    write(content: string): void;
}
