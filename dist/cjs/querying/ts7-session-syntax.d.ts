/** Purpose: Preserve selected syntax outside the program without admitting those nodes to the checker. */
import type { ScriptKind } from "typescript7/ast";
import { type QuerySession } from "./ts7-session";
import type { CompilerNode, Source, Span } from "./typescript-evidence";
export declare const selectedSource: (session: QuerySession, file: string) => Source;
export declare const isChecked: (session: QuerySession, source: Source) => boolean;
export declare const syntaxPosition: (session: QuerySession, node: CompilerNode) => Span;
export declare const withSyntaxSource: <T>(text: string, scriptKind: ScriptKind, run: (source: Source) => T) => T;
