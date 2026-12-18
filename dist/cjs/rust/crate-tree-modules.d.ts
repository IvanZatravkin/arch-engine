import type { QueryContext } from "../querying";
import { type RustCrateInput } from "./modules";
import { type ModNode } from "./use-tree";
import { type RustParser } from "./syntax";
import type { RustTreeLimit, RustTreeModule, RustTreeRoot } from "./crate-tree-types";
export interface RustModuleCollection {
    readonly modules: readonly RustTreeModule[];
    readonly modNodes: ReadonlyMap<string, ModNode>;
    readonly moduleIdByNode: ReadonlyMap<string, string>;
    readonly useCfg: ReadonlyMap<string, string>;
    readonly limits: readonly RustTreeLimit[];
}
export declare const collectRustModules: (files: Readonly<Record<string, string>>, inventory: readonly string[], parser: RustParser, snapshot: QueryContext["files"], roots: readonly RustTreeRoot[], crateInputs: readonly RustCrateInput[]) => RustModuleCollection;
