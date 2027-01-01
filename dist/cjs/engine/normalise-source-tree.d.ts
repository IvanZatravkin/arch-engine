import type { collectImportTree } from "../querying/source-tree";
import type { ReviewSourceTree } from "../querying/typescript-evidence";
import type { ProviderOutput } from "./store";
export type Language = "rust" | "typescript";
type Tree = ReviewSourceTree | ReturnType<typeof collectImportTree>;
export declare const normaliseSourceTree: (language: Language, tree: Tree) => ProviderOutput;
export {};
