/** Purpose: Retain call literals and object map entries from the captured review syntax. */
import * as astNs from "typescript7/ast";
import type { CallExpression, NewExpression, Node, VariableDeclaration } from "typescript7/ast";
import type { CallLiteralFact, DeclarationRef, ObjectMapFact, SymbolDeclarationRef } from "./source-tree-facts";
import { type SiteResolution } from "./ts7-evidence/origins";
import type { QuerySession } from "./ts7-session";
export declare const callLiteralsOf: (session: QuerySession, calls: readonly (CallExpression | NewExpression)[], owners: ReadonlyMap<Node, SymbolDeclarationRef>, ends?: boolean, position?: (node: Node) => CallLiteralFact["location"]) => CallLiteralFact[];
export declare const objectMapNodes: (variables: readonly VariableDeclaration[]) => {
    entryNodes: Set<astNs.Node>;
    freezeCalls: Set<astNs.Node>;
};
export declare const objectMapsOf: (session: QuerySession, variables: readonly VariableDeclaration[], resolution: SiteResolution, describe: (node: VariableDeclaration) => Omit<ObjectMapFact, "entries"> | undefined, reference: (node: Node) => DeclarationRef | undefined, position: (node: Node) => {
    line: number;
    column: number;
}) => ObjectMapFact[];
