import * as astNs from "typescript7/ast";
import type { Node, SourceFile } from "typescript7/ast";
import type { Symbol as CompilerSymbol } from "typescript7/sync";
import type { QuerySession } from "./ts7-session";
export interface PackageExportSelector {
    readonly packageName: string;
    readonly exportName: string;
}
export type SymbolIdentity = {
    readonly file: string;
    readonly symbol: string;
};
export declare const projectPath: (source: SourceFile, rootDirectory: string, session?: QuerySession) => string;
export declare const identityKey: ({ file, symbol }: SymbolIdentity) => string;
export declare function primeSymbols(session: QuerySession, nodes: readonly Node[]): void;
export declare const resolvedSymbol: (session: QuerySession, symbol: CompilerSymbol | undefined) => CompilerSymbol | undefined;
export declare const declarationsOf: (session: QuerySession, node: Node) => Node[];
export declare function identitiesOf(session: QuerySession, node: Node, rootDirectory: string): SymbolIdentity[];
export declare const comesFromPackage: (session: QuerySession, node: Node, name: string) => boolean;
export declare function comesFromPackageExport(session: QuerySession, node: Node, selector: PackageExportSelector, seen?: Set<astNs.Node>): boolean;
