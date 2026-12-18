import type { RustCrateInput, RustCrateUseDependency } from "./modules";
import type { ModNode } from "./use-tree";
import type { RustTreeLimit, RustTreeUse } from "./crate-tree-types";
export declare const collectRustUses: (modNodes: ReadonlyMap<string, ModNode>, moduleIds: ReadonlyMap<string, string>, useCfg: ReadonlyMap<string, string>, crates: readonly RustCrateInput[], dependencies: readonly RustCrateUseDependency[]) => {
    readonly uses: readonly RustTreeUse[];
    readonly limits: readonly RustTreeLimit[];
};
