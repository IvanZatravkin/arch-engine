/** Purpose: Lease a read-only TypeScript query session for the lifetime of synchronous collection. */
import * as ast from "typescript7/ast";
import type { Symbol as CompilerSymbol } from "typescript7/sync";
import type { QueryContext } from "./index";
import { type Ts7Host, type Ts7HostInput } from "./ts7-host";
import { type SemanticQueries } from "./ts7-session-semantics";
import type { CompilerNode, DeclRef, ModuleTarget, Source, Span } from "./typescript-evidence";
export interface QuerySession extends SemanticQueries {
    readonly ast: typeof ast;
    /** Captured paths selected by a valid tsconfig or jsconfig, in config order, before explicit roots or imports. */
    readonly configuredFiles: readonly string[];
    readonly syntacticDiagnostics: readonly string[];
    readonly sourceFor: (file: string) => Source | undefined;
    readonly relative: (path: string) => string | undefined;
    readonly pathOf: (source: Source) => string | undefined;
    readonly positionOf: (node: CompilerNode) => Span;
    readonly resolutionOf: (literal: CompilerNode) => ModuleTarget;
    readonly isLibrary: (source: Source) => boolean;
    readonly isDependency: (source: Source) => boolean;
    readonly dependencyPathOf: (source: Source) => string | undefined;
    readonly declarationAt: (node: unknown) => DeclRef | undefined;
}
export declare const hostForSession: (session: QuerySession) => Ts7Host;
export declare const handlesForSession: (session: QuerySession) => (handles: readonly import("typescript7/sync", { with: { "resolution-mode": "import" } }).NodeHandle[]) => (handle?: import("typescript7/sync", { with: { "resolution-mode": "import" } }).NodeHandle) => ast.Node | undefined;
export declare const registerSessionSymbols: (session: QuerySession, symbols: readonly (CompilerSymbol | undefined)[]) => void;
export declare const bindSessionDeclarations: (session: QuerySession, resolver: QuerySession["declarationAt"]) => void;
export declare const requireQuerySession: (context: QueryContext) => QuerySession;
export declare const acquireQuerySession: (input: Ts7HostInput) => {
    session: QuerySession;
    close(): void;
};
export declare const withQuerySession: <T>(input: Ts7HostInput, run: (session: QuerySession) => T) => T;
