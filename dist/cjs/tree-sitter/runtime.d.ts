import type { TreeSitterLanguageRuntime, TreeSitterLoadOptions, TreeSitterTableRow } from "./types";
export declare const clearTreeSitterRuntimeCache: () => void;
export declare const loadTreeSitterLanguage: (row: TreeSitterTableRow, options?: TreeSitterLoadOptions) => Promise<TreeSitterLanguageRuntime>;
