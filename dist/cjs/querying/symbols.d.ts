import { Node as MorphNode, type SourceFile, type Symbol as MorphSymbol } from "ts-morph";
interface PackageExportSelector {
    readonly packageName: string;
    readonly exportName: string;
}
type SymbolIdentity = {
    readonly file: string;
    readonly symbol: string;
};
declare const projectPath: (source: SourceFile, rootDirectory: string) => string;
declare const resolvedSymbol: (symbol: MorphSymbol | undefined) => MorphSymbol | undefined;
declare const declarationsOf: (node: MorphNode) => MorphNode[];
declare const identitiesOf: (node: MorphNode, rootDirectory: string) => SymbolIdentity[];
declare const identityKey: ({ file, symbol }: SymbolIdentity) => string;
declare const comesFromPackage: (node: MorphNode, packageName: string) => boolean;
declare const comesFromPackageExport: (node: MorphNode, selector: PackageExportSelector, seen?: Set<MorphNode<import("ts-morph").ts.Node>>) => boolean;
export { comesFromPackage, comesFromPackageExport, declarationsOf, identitiesOf, identityKey, projectPath, resolvedSymbol, };
export type { PackageExportSelector, SymbolIdentity };
