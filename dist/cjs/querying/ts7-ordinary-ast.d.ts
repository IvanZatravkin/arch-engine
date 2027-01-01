import type { Node, SourceFile } from "typescript7/ast";
import type { QueryContext } from "./index";
import type { SourceDeclarationKind, SourceModuleAst, SymbolDeclarationRef } from "./source-tree-facts";
export declare function declarationKind(node: Node): SourceDeclarationKind | undefined;
export declare const memberName: (node: Node) => string | undefined;
export declare const declarationName: (node: Node) => string | undefined;
export declare const endOf: (node: Node) => {
    endColumn: number;
    endLine: number;
};
export declare const locationOf: (node: Node, ends?: boolean) => {
    endColumn?: number | undefined;
    endLine?: number | undefined;
    column: number;
    line: number;
};
export declare const qualifiedNameOf: (node: Node, name?: string) => string | undefined;
export declare const topDeclarations: (source: SourceFile) => Node[];
export declare function sourceModuleAst(source: SourceFile, filePath: string, context: QueryContext, nodes: Node[], exported: ReadonlyMap<Node, Set<string>>, owners?: Map<Node, SymbolDeclarationRef>): SourceModuleAst;
