/** Purpose: Parse `[workspace.lints]` and crate `[lints]` declarations from Cargo manifests. */
export type CargoLintLevel = "allow" | "warn" | "deny" | "forbid";
export type CargoLintScope = "workspace" | "crate";
export interface RustCargoLintFact {
    readonly scope: CargoLintScope;
    readonly crate?: string;
    readonly manifest: string;
    readonly line: number;
    readonly tool: string;
    readonly lint: string;
    readonly level: CargoLintLevel;
    readonly inherited: boolean;
    readonly priority?: number;
}
export interface CargoManifestLike {
    readonly file: string;
    readonly doc: Record<string, unknown>;
    readonly lineOf: (parts: readonly string[]) => number | undefined;
}
export interface CargoLimitEntry {
    readonly file: string;
    readonly line?: number;
    readonly kind: "parse-error" | "not-collected";
    readonly detail: string;
}
export interface WorkspaceLintTable {
    readonly lints: readonly RustCargoLintFact[];
    readonly hasTable: boolean;
    readonly tools: ReadonlySet<string>;
}
export declare const collectWorkspaceLints: (root: CargoManifestLike | undefined, limits: CargoLimitEntry[]) => WorkspaceLintTable;
export declare const collectCrateLints: (manifest: CargoManifestLike, crateId: string, workspace: WorkspaceLintTable, limits: CargoLimitEntry[]) => {
    readonly lints: readonly RustCargoLintFact[];
    readonly hasLints: boolean;
    readonly lintsInherited: boolean;
};
