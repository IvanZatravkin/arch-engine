/** Purpose: Collect per-module Rust declarations, inline `mod` trees, and expanded `use` leaves for fixpoint resolution. */
import { type RustSyntaxNode } from "./syntax";
import type { RustModule } from "./modules";
import { type RustRawCallPath } from "./call-paths";
export interface RawUse {
    readonly segments: readonly string[];
    readonly alias?: string;
    readonly isWildcard: boolean;
    readonly pub: boolean;
    readonly line: number;
    readonly column: number;
    readonly endLine: number;
    readonly endColumn: number;
    readonly declarationLine: number;
    readonly declarationColumn: number;
    readonly inCfgTest: boolean;
    readonly unparsed?: boolean;
    readonly rawPath: string;
    readonly specifier: string;
    readonly declKey: string;
    readonly scopeKey: string;
    readonly moduleScope: boolean;
}
export interface ImportedSymbol {
    readonly targetId: string;
    readonly isModule: boolean;
    readonly itemName?: string;
    readonly unverified?: boolean;
}
export interface ModNode {
    readonly id: string;
    readonly filePath: string;
    readonly rootId: string;
    readonly allReachableViaCfgTest: boolean;
    readonly parent: ModNode | undefined;
    readonly crateManifest: string | undefined;
    readonly children: Map<string, ModNode>;
    readonly unmodelledChildren: Map<string, string>;
    readonly localDecls: Set<string>;
    readonly localTypes: Set<string>;
    readonly enumVariants: Map<string, Set<string>>;
    hasGlobReexport: boolean;
    hasItemMacro: boolean;
    readonly rawUses: RawUse[];
    readonly rawCalls: RustRawCallPath[];
    readonly importedSymbols: Map<string, ImportedSymbol>;
    readonly scopedImportedSymbols: Map<string, Map<string, ImportedSymbol>>;
    readonly reexportedModules: Map<string, ModNode>;
    readonly reexportedExternalItems: Set<string>;
    readonly exportedMacros: Set<string>;
}
export declare const spanOfNode: (node: RustSyntaxNode) => {
    endColumn: number;
    endLine: number;
    line: number;
    column: number;
};
export declare const hasInnerCfgTest: (node: RustSyntaxNode) => boolean;
export declare const formatUsePath: (segments: readonly string[]) => string;
export declare const buildModNodes: (modules: readonly RustModule[], options?: {
    readonly includeCalls?: boolean;
}) => Map<string, ModNode>;
