import type { RustParser } from "./syntax";
import type { RustCrateTree } from "./crate-tree-types";
export declare const collectRustCrateTree: (files: Readonly<Record<string, string>>, inventory: readonly string[], parser: RustParser) => RustCrateTree;
export type { RustCrateTree, RustTreeAnchor, RustTreeCrate, RustTreeDependency, RustTreeLimit, RustTreeLimitKind, RustTreeModule, RustTreeUse, RustTreeWorkspace, } from "./crate-tree-types";
