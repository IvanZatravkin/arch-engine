/** Purpose: Resolve loader shadowing through raw symbols, or lexical scopes in syntax-only JS. */
import * as astNs from "typescript7/ast";
import type { Node, StringLiteralLikeNode } from "typescript7/ast";
import { type QuerySession } from "./ts7-session";
export declare function importLiteral(node: Node): StringLiteralLikeNode | undefined;
/** Resolve all the bare callees and possible createRequire factories in two ordered batches. */
export declare function loaderBindings(session: QuerySession, nodes: readonly Node[]): Set<astNs.Identifier>;
