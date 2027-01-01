import type { Node, SourceFile } from "typescript7/ast";
import type { SymbolDeclarationRef, SymbolRelationFact } from "./source-tree-facts";
import type { QuerySession } from "./ts7-session";
export declare function collectSymbolRelations(session: QuerySession, sources: Iterable<SourceFile>, owners: ReadonlyMap<Node, SymbolDeclarationRef>, ends?: boolean): {
    symbolRelations: SymbolRelationFact[];
    callLiterals: import("./source-tree-facts").CallLiteralFact[];
};
