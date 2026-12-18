/** Purpose: Resolve Rust call paths through the module graph and resolved `use` bindings. */
import { type UseOutcome, type UseResolutionContext } from "./use-resolution";
import type { ModNode } from "./use-tree";
export interface RustCallResolutionFact {
    readonly file: string;
    readonly endLine: number;
    readonly endColumn: number;
    readonly callKind: "function" | "method" | "macro";
    readonly methodName?: string;
    readonly text: string;
    readonly outcome: "resolved" | "external" | "dispatch" | "ambiguous" | "unresolved";
    readonly targetFile?: string;
    readonly targetName?: string;
    readonly detail?: string;
    readonly candidateCount?: number;
}
type ResolveSegments = (mod: ModNode, segments: readonly string[], scopeKey?: string) => UseOutcome;
/** Resolves call facts after the `use` fixpoint populated module and lexical bindings. */
export declare const resolveRustCalls: (modNodes: ReadonlyMap<string, ModNode>, ctx: UseResolutionContext, resolveSegments: ResolveSegments) => readonly RustCallResolutionFact[];
export {};
