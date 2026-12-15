import type { collectImportTree } from "../querying/source-tree";
import type { SourceTreeFacts } from "../querying/source-tree-facts";
import type { ProviderOutput } from "./store";
export type Language = "rust" | "typescript";
type Tree = SourceTreeFacts | ReturnType<typeof collectImportTree>;
export declare const normaliseSourceTree: (language: Language, tree: Tree) => ProviderOutput;
export {};
