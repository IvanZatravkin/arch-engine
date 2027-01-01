/** Purpose: Index review identities and source syntax during one local preorder traversal. */
import * as astNs from "typescript7/ast";
import type { Node, SourceFile } from "typescript7/ast";
import { type QuerySession } from "../ts7-session";
import type { DeclarationKind, DeclRef } from "../typescript-evidence";
export declare function declarationKind(node: Node): DeclarationKind | undefined;
export declare const nameNode: (node: Node) => Node | undefined;
export declare const nameOf: (node: Node) => string | undefined;
export declare const functionValue: (node: Node) => astNs.FunctionExpression | astNs.ArrowFunction | undefined;
export declare const isCallable: (node: Node) => boolean;
export declare const isTypeOnly: (node: Node) => node is astNs.InterfaceDeclaration | astNs.PropertySignatureDeclaration | astNs.MethodSignatureDeclaration | astNs.TypeAliasDeclaration;
export declare function topLevel(node: Node): boolean;
export declare function selected(node: Node, includeNested: boolean | undefined, includeSymbols: boolean | undefined, owners: ReadonlyMap<Node, unknown>): boolean;
export declare function qualifiedName(node: Node, name: string, anonymousScope?: (node: Node, label: string) => string): string;
export interface Index {
    readonly sources: readonly SourceFile[];
    readonly nodes: readonly Node[];
    readonly declarations: ReadonlyMap<Node, DeclRef>;
    readonly jsxOwners: ReadonlySet<Node>;
    readonly declarationAt: (node: unknown) => DeclRef | undefined;
}
export declare function collectIndex(session: QuerySession, files: readonly string[]): Index;
export declare function ownerOf(index: Index, node: Node, scope?: "declaration" | "module" | "symbol"): DeclRef | undefined;
