/** Purpose: Preserve ordinary fact coordinates independently of native evidence spans. */
import type { CompilerNode } from "./typescript-evidence";
/** A CR resets the column, only LF advances the line. Unicode separators count toward the column. */
export declare const legacyPosition: (node: CompilerNode) => {
    line: number;
    column: number;
};
