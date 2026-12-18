import type { DependencyKind } from "./cargo-manifest";
export type RustTreeLimitKind = "manifest-uncaptured" | "manifest-unparsed" | "member-missing" | "unsupported-key" | "rust-parse-error" | "rust-uncaptured" | "unsupported-module" | "cfg-module" | "macro-module" | "module-missing" | "use-unresolved" | "use-unverified" | "unreachable-file";
export interface RustTreeAnchor {
    readonly file: string;
    readonly line: number;
}
export interface RustTreeCrate {
    readonly id: string;
    readonly name: string;
    readonly manifest: string;
    readonly line: number;
    readonly workspace?: string;
    readonly external: number;
}
export interface RustTreeWorkspace {
    readonly manifest: string;
    readonly members: readonly string[];
}
export interface RustTreeDependency {
    readonly from: string;
    readonly to: string;
    readonly dependencyKind: DependencyKind;
    readonly platform?: string;
    readonly optional?: {
        readonly features: readonly string[];
    };
    readonly anchor: RustTreeAnchor;
}
export interface RustTreeModule {
    readonly id: string;
    readonly crate: string;
    readonly target: string;
    readonly path: readonly string[];
    readonly kind: "root" | "file" | "inline";
    readonly parent?: string;
    readonly file: string;
    readonly cfg?: string;
    readonly anchor: RustTreeAnchor;
}
export interface RustTreeUse {
    readonly from: string;
    readonly fromCrate: string;
    readonly to: string;
    readonly toCrate: string;
    readonly path: string;
    readonly pub?: boolean;
    readonly cfg?: string;
    readonly anchor: RustTreeAnchor;
}
export interface RustTreeLimit {
    readonly kind: RustTreeLimitKind;
    readonly file: string;
    readonly line?: number;
    readonly detail: string;
}
export interface RustCrateTree {
    readonly workspaces: readonly RustTreeWorkspace[];
    readonly crates: readonly RustTreeCrate[];
    readonly dependencies: readonly RustTreeDependency[];
    readonly modules: readonly RustTreeModule[];
    readonly uses: readonly RustTreeUse[];
    readonly limits: readonly RustTreeLimit[];
}
export interface RustTreeRoot {
    readonly crate: string;
    readonly manifest: string;
    readonly target: string;
    readonly kind: "lib" | "bin" | "test" | "example" | "bench";
    readonly name: string;
    readonly file: string;
    readonly id: string;
}
