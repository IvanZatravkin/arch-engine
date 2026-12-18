import { type QueryContext, type SourceModuleInput } from "../querying";
import type { RustCrateRootKind } from "../querying/source-tree-facts";
import type { RustCrateTarget } from "./cargo";
import { type RustParser, type RustSyntaxNode } from "./syntax";
export { resolveRustUses, useEdges } from "./uses";
/**
 * One module of one crate: its syntax tree, parent and the modules it declares with `mod x;`. A file several crates
 * share, such as `tests/support/mod.rs` under two integration tests, is one module per crate.
 */
export interface RustModule extends SourceModuleInput {
    readonly children: Map<string, RustModule>;
    readonly inlineChildren: readonly {
        readonly inline: readonly string[];
        readonly name: string;
        readonly child: RustModule;
    }[];
    readonly unmodelledChildren: Map<string, string>;
    readonly parent: RustModule | undefined;
    readonly tree: RustSyntaxNode;
    readonly crateManifest?: string;
    readonly rootId: string;
    readonly isCrateRoot: boolean;
    readonly crateRootKind?: RustCrateRootKind;
    readonly allReachableViaCfgTest: boolean;
    readonly submoduleTargets: Readonly<Record<string, string>>;
    readonly modulePath?: string;
}
export interface RustCrateInput {
    readonly manifest: string;
    readonly id: string;
    /** Bare Cargo package name used in Rust crate paths. */
    readonly name?: string;
    readonly directory: string;
    readonly libRoot?: string;
    readonly targetRoots: readonly string[];
    readonly targets?: readonly RustCrateTarget[];
    readonly depIdents?: ReadonlyMap<string, string | null>;
}
export interface RustCrateUseDependency {
    readonly fromManifest: string;
    readonly toManifest: string;
    readonly alias: string;
}
/**
 * Loads the module tree of every crate root in the source population, as one list in path order (the order TypeScript
 * facts use). `#[path = "…"]` on a top-level `mod x;` is followed relative to the declaring file's directory, and a
 * module declared twice in one crate, as `#[cfg]` alternatives do, is loaded once. Without `reportLimit`, an unresolved
 * `mod x;` or a population file no crate root reaches throws; with it, the affected file is reported and collection continues.
 */
export declare const loadRustModules: (context: QueryContext, parser: RustParser, crates?: readonly RustCrateInput[], reportLimit?: (file: string, detail: string, targetFile?: string, kind?: "parse" | "module" | "module-path") => void) => readonly RustModule[];
