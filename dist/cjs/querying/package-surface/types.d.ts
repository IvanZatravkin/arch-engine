import type { SourceModuleKind } from "../index";
export type PackageEntryState = "blocked" | "escape" | "javascript-only" | "missing" | "pattern" | "resolved" | "unknown";
export interface PackageLocation {
    readonly column: number;
    readonly endColumn: number;
    readonly endLine: number;
    readonly line: number;
}
export interface PackageEntryFact extends PackageLocation {
    readonly arrayOrdinals: readonly number[];
    readonly conditionPath: readonly string[];
    readonly field: string;
    readonly incomplete?: readonly string[];
    readonly module: string | undefined;
    readonly relatedFiles?: readonly string[];
    readonly state: PackageEntryState;
    readonly subpath: string;
    readonly target: string | undefined;
}
export interface PackageAliasFact extends PackageLocation {
    readonly filePath: string;
    readonly module: string;
    readonly name: string;
    readonly subpath: string;
}
export interface PackageDeclarationFact extends PackageLocation {
    readonly aliases: readonly PackageAliasFact[];
    readonly documented: boolean;
    readonly external: boolean;
    readonly exportedAs: readonly {
        readonly name: string;
        readonly subpath: string;
    }[];
    readonly filePath: string;
    readonly kind: "class" | "enum" | "function" | "interface" | "member" | "namespace" | "type" | "variable";
    readonly locations: readonly PackageLocation[];
    readonly moduleKind: SourceModuleKind | undefined;
    readonly name: string;
    /** Present on members to distinguish parents that share a qualified name. */
    readonly parentKind?: Exclude<PackageDeclarationFact["kind"], "member">;
    readonly parentName?: string;
    readonly qualifiedName: string;
    readonly static: boolean;
}
export interface PackageSurfaceFacts {
    readonly declarations: readonly PackageDeclarationFact[];
    readonly entries: readonly PackageEntryFact[];
    readonly manifest: string;
    readonly packageName: string | undefined;
    readonly state: "invalid" | "missing" | "uncaptured" | "valid";
}
export interface PackageSurfaceQueryConfig {
    /** Root-relative manifest path. Defaults to package.json. */
    readonly manifestPath?: string;
    /** Authored source root relative to the package directory. */
    readonly authoredRoot: string;
}
