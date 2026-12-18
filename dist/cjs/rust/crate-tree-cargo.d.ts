import { SnapshotFileSystem } from "../snapshot";
import type { RustCrateInput, RustCrateUseDependency } from "./modules";
import type { RustTreeCrate, RustTreeDependency, RustTreeLimit, RustTreeRoot, RustTreeWorkspace } from "./crate-tree-types";
interface CargoTree {
    readonly roots: readonly RustTreeRoot[];
    readonly crates: readonly RustTreeCrate[];
    readonly workspaces: readonly RustTreeWorkspace[];
    readonly dependencies: readonly RustTreeDependency[];
    readonly crateInputs: readonly RustCrateInput[];
    readonly useDependencies: readonly RustCrateUseDependency[];
    readonly limits: readonly RustTreeLimit[];
    readonly files: SnapshotFileSystem;
}
export declare const collectCargoTree: (files: Readonly<Record<string, string>>, inventory: readonly string[]) => CargoTree;
export declare const rootKey: (manifest: string, path: string) => string;
export {};
