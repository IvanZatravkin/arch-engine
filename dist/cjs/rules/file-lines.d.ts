import { type ArchitectureRule } from "../core";
import type { FactKey, RepositoryFileFact } from "../querying";
export declare const DEFAULT_MAX_FILE_LINES = 250;
interface FileLinesGuidance {
    readonly how?: string | ((filePath: string) => string);
    readonly why?: string;
}
interface FileLinesPolicy {
    readonly exclude?: readonly string[];
    readonly guidance?: FileLinesGuidance;
    readonly include?: readonly string[];
    readonly maxLines?: number;
    readonly ruleId?: string;
}
export declare const fileLinesFindings: (policy: FileLinesPolicy, factKey: FactKey<RepositoryFileFact>) => ArchitectureRule;
export type { FileLinesGuidance, FileLinesPolicy };
