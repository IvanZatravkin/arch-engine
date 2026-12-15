/** Purpose: Two-pass Rust `use` resolution across modules, inline `mod`s, `pub use` re-exports, and Cargo crates. */
import type { ConsumerEdgeFact } from "../querying";
import type { RustUseSiteFact } from "../querying/source-tree-facts";
import type { RustCrateInput, RustCrateUseDependency, RustModule } from "./modules";
/**
 * Resolves `use` edges and per-leaf `use` site facts across modules, inline `mod`s, `pub`/`pub(crate)` re-exports,
 * own-crate root paths, and Cargo path dependencies.
 */
export declare const resolveRustUses: (modules: readonly RustModule[], limits?: {
    readonly file: string;
    readonly line: number;
    readonly detail: string;
}[], dependencies?: readonly RustCrateUseDependency[], crates?: readonly RustCrateInput[], throwOnRootSuper?: boolean, inlineUsePaths?: boolean) => {
    readonly edges: readonly ConsumerEdgeFact[];
    readonly useSites: readonly RustUseSiteFact[];
};
export declare const useEdges: (modules: readonly RustModule[], limits?: {
    readonly file: string;
    readonly line: number;
    readonly detail: string;
}[], dependencies?: readonly RustCrateUseDependency[], crates?: readonly RustCrateInput[], throwOnRootSuper?: boolean, inlineUsePaths?: boolean) => readonly ConsumerEdgeFact[];
