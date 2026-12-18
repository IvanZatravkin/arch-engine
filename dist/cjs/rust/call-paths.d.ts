import { type RustSyntaxNode } from "./syntax";
export interface RustRawCallPath {
    readonly file: string;
    readonly scopeKey: string;
    readonly callKind: "function" | "method" | "macro";
    readonly methodName?: string;
    readonly segments: readonly string[];
    readonly text: string;
    readonly endLine: number;
    readonly endColumn: number;
}
/** Collects the call nodes owned by one module, leaving inline `mod` bodies to their own ModNode. */
export declare const collectRawCallPaths: (root: RustSyntaxNode, file: string, moduleScopeKey: string) => readonly RustRawCallPath[];
