/** Purpose: Shared source-tree fact types separated from the querying barrel to keep file length bounded. */
import type { SourceModuleKind } from "./source-tree";
import type { RustCallResolutionFact } from "../rust/call-resolution.js";
export interface SourceModuleInput {
    readonly filePath: string;
    readonly kind: SourceModuleKind;
}
export type SourceDeclarationKind = "class" | "enum" | "function" | "interface" | "member" | "module" | "namespace" | "type" | "variable";
export interface SourceDeclarationFact {
    readonly filePath: string;
    readonly kind: SourceDeclarationKind;
    readonly name: string;
    readonly qualifiedName?: string;
    readonly signature?: string;
    readonly exported: boolean;
    readonly defaultExport: boolean;
    readonly line: number;
    readonly column: number;
    readonly identityLine?: number;
    readonly identityColumn?: number;
    readonly endLine?: number;
    readonly endColumn?: number;
}
export interface ClassFact {
    readonly filePath: string;
    readonly name: string;
    readonly qualifiedName?: string;
    readonly exported: boolean;
    readonly abstract: boolean;
    readonly line: number;
    readonly column: number;
}
export interface DeclarationRef {
    readonly filePath: string;
    readonly name: string;
    readonly qualifiedName?: string;
    readonly kind?: SourceDeclarationKind;
}
export interface InheritanceFact {
    readonly kind?: "extends" | "implements";
    readonly derived: DeclarationRef;
    readonly base: DeclarationRef | undefined;
    readonly baseText: string;
    readonly resolved: boolean;
    readonly line: number;
    readonly column: number;
}
export interface ExportFact {
    readonly sourceFile: string;
    readonly exportedName: string;
    readonly target: DeclarationRef | undefined;
    readonly kind: "local" | "re-export";
    readonly typeOnly: boolean;
    readonly line: number;
    readonly column: number;
}
export interface ObjectMapEntryFact {
    readonly key: string;
    readonly value?: string | number;
    readonly target: DeclarationRef | undefined;
    readonly line: number;
    readonly column: number;
}
export interface ObjectMapFact {
    readonly filePath: string;
    readonly name: string;
    readonly exported: boolean;
    readonly entries: readonly ObjectMapEntryFact[];
}
export type RustCrateRootKind = "lib" | "bin" | "test" | "example" | "bench";
export type RustUseResolution = "local" | "unverified" | "external" | "unresolved" | "unparsed";
export interface RustUseSiteFact {
    readonly filePath: string;
    readonly line: number;
    readonly column: number;
    readonly endLine: number;
    readonly endColumn: number;
    readonly declarationLine: number;
    readonly declarationColumn: number;
    readonly kind: "import" | "re-export";
    readonly rawPath: string;
    readonly specifier: string;
    readonly inCfgTest: boolean;
    readonly inlinePath?: boolean;
    readonly resolution: RustUseResolution;
    readonly targetFile?: string;
    readonly targetName?: string;
    readonly crateName?: string;
}
export interface SourceModuleAst {
    readonly declarations: readonly SourceDeclarationFact[];
    readonly exportedDeclarations: readonly SourceDeclarationFact[];
    readonly passThrough: boolean;
    readonly impureBarrelLine?: number;
    readonly declaresModules?: boolean;
}
export interface SourceModuleFact extends SourceModuleInput {
    readonly absolutePath: string;
    readonly ast: SourceModuleAst;
    readonly layer: string | undefined;
    readonly layerRoot: string | undefined;
    readonly layerRootPath: string | undefined;
    readonly isCrateRoot?: boolean;
    readonly crateRootKind?: RustCrateRootKind;
    readonly allReachableViaCfgTest?: boolean;
    readonly submoduleTargets?: Readonly<Record<string, string>>;
    readonly modulePath?: string;
}
export interface ConsumerEdgeFact {
    readonly consumer: string;
    readonly kind: "dynamic-import" | "import" | "re-export" | "require" | "resource" | "type-import";
    /** The resolved target is outside the selected module population. */
    readonly outOfScope?: true;
    readonly target: string;
    readonly specifier: string;
    /** Explicit type-only syntax, rather than a prediction of compiler import elision. */
    readonly typeOnly: boolean;
    readonly line: number;
    readonly column: number;
    readonly endLine?: number;
    readonly endColumn?: number;
}
export interface UnresolvedImportFact {
    readonly filePath: string;
    readonly specifier: string;
    readonly line: number;
    readonly kind: ConsumerEdgeFact["kind"];
    readonly typeOnly?: boolean;
    readonly targetFile?: string;
}
export interface SourceDirectoryFact {
    readonly childDirectories: readonly string[];
    readonly directChildren: readonly string[];
    readonly directModules: readonly SourceModuleFact[];
    readonly directoryPath: string;
    readonly roles: readonly SourceModuleKind[];
    readonly runtimeChildDirectories: readonly string[];
    readonly sourceRoot: boolean;
}
export type SymbolRelationKind = "call" | "construct" | "jsx" | "reference" | "type-reference";
export interface SymbolDeclarationRef extends DeclarationRef {
    readonly line: number;
    readonly column: number;
    readonly endLine?: number;
    readonly endColumn?: number;
}
export type SymbolRelationFact = {
    readonly source: SymbolDeclarationRef;
    readonly kind: SymbolRelationKind;
    readonly evidence: {
        readonly filePath: string;
        readonly line: number;
        readonly column: number;
        readonly endLine?: number;
        readonly endColumn?: number;
    };
    /** The operand as written (`openPass` for an aliased import); only with `includeEndPositions`. */
    readonly operandText?: string;
} & ({
    readonly target: SymbolDeclarationRef;
    readonly external?: true;
    readonly targetText?: never;
} | {
    readonly target?: never;
    readonly external?: never;
    readonly targetText: string;
});
export interface CallLiteralFact {
    readonly filePath: string;
    readonly owner: SymbolDeclarationRef;
    readonly callKind: "call" | "construct";
    readonly callLocation: {
        readonly line: number;
        readonly column: number;
        readonly endLine?: number;
        readonly endColumn?: number;
    };
    readonly callee: string;
    readonly argument: number;
    readonly property?: string;
    readonly value: string;
    readonly location: {
        readonly line: number;
        readonly column: number;
        readonly endLine?: number;
        readonly endColumn?: number;
    };
}
export interface SourceTreeFacts {
    readonly consumers: readonly ConsumerEdgeFact[];
    readonly declarations: readonly SourceDeclarationFact[];
    readonly directories: readonly SourceDirectoryFact[];
    readonly exports: readonly ExportFact[];
    readonly inheritance: readonly InheritanceFact[];
    readonly classes: readonly ClassFact[];
    readonly modules: readonly SourceModuleFact[];
    readonly objectMaps: readonly ObjectMapFact[];
    readonly externalImports?: readonly (Omit<ConsumerEdgeFact, "target"> & {
        readonly packageName: string;
        readonly unresolved?: true;
    })[];
    readonly unresolvedImports?: readonly UnresolvedImportFact[];
    readonly inputErrors?: readonly {
        readonly detail: string;
        readonly filePath: string;
    }[];
    readonly symbolRelations?: readonly SymbolRelationFact[];
    readonly callLiterals?: readonly CallLiteralFact[];
    readonly rustUses?: readonly RustUseSiteFact[];
    readonly rustCallResolutions?: readonly RustCallResolutionFact[];
}
