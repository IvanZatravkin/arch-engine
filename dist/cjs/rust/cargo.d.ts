import type { SnapshotFileSystem } from "../snapshot";
import { type CargoLimitEntry, type CargoLintLevel, type CargoLintScope, type RustCargoLintFact } from "./cargo-lints";
import { type DependencyKind, type RustCrateTarget, type RustCrateTargetKind } from "./cargo-manifest";
export type { CargoLintLevel, CargoLintScope, RustCargoLintFact };
export type { DependencyKind, RustCrateTarget, RustCrateTargetKind };
export interface RustCrateFact {
    readonly id: string;
    /** Bare `[package].name`, even when `id` is compound to disambiguate packages. */
    readonly packageName: string;
    readonly manifest: string;
    /** The workspace manifest that owns this package, when it belongs to a workspace. */
    readonly workspaceManifest?: string;
    readonly line: number;
    external: number;
    readonly directory: string;
    readonly libRoot?: string;
    readonly targetRoots: readonly string[];
    readonly targets: readonly RustCrateTarget[];
    readonly depIdents: ReadonlyMap<string, string | null>;
    readonly hasLints: boolean;
    readonly lintsInherited: boolean;
}
export interface RustCrateDependencyFact {
    readonly from: string;
    readonly to: string;
    readonly kind: DependencyKind;
    readonly platform?: string;
    readonly optional?: {
        readonly features: readonly string[];
    };
    readonly file: string;
    readonly line: number;
    readonly fromManifest: string;
    readonly toManifest: string;
    readonly alias: string;
}
export interface RustExternalDependencyFact {
    readonly from: string;
    readonly fromManifest: string;
    readonly file: string;
    readonly line: number;
    readonly alias: string;
    readonly packageName: string;
    readonly kind: DependencyKind;
    readonly platform?: string;
    readonly optional?: {
        readonly features: readonly string[];
    };
}
export interface RustCargoFacts {
    readonly crates: readonly RustCrateFact[];
    readonly dependencies: readonly RustCrateDependencyFact[];
    readonly externalDependencies: readonly RustExternalDependencyFact[];
    readonly lints: readonly RustCargoLintFact[];
    readonly limits: readonly CargoLimitEntry[];
}
export declare const hasCargoParser: () => boolean;
/** Missing parser is reported separately so Rust source facts can still be collected. */
export declare const buildRustCargoFacts: (files: SnapshotFileSystem) => RustCargoFacts | undefined;
