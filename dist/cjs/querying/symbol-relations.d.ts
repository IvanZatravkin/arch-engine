import { Node, type SourceFile } from "ts-morph";
import type { SymbolDeclarationRef, SymbolRelationFact } from "./index";
export declare const operandOf: (node: Node) => Node;
export declare const literalKey: (node: Node) => import("ts-morph").StringLiteral | import("ts-morph").NumericLiteral | undefined;
export declare const isReference: (node: Node) => boolean;
/** The canonical ownership walk shared by legacy relations and rich review observations. */
export declare const walkSymbolNodes: <T>(file: SourceFile, initialOwner: T, ownerFor: (node: Node) => T | undefined, visit: (node: Node, owner: T) => void) => void;
export declare const collectSymbolRelations: (sourceFiles: Iterable<SourceFile>, rootDirectory: string, owners: ReadonlyMap<Node, SymbolDeclarationRef>, ends?: boolean) => SymbolRelationFact[];
