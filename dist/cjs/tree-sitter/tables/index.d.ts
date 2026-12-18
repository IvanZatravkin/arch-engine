/** Purpose: Registry of self-contained tree-sitter language tables. */
import type { TreeSitterTableRow } from "../types";
export declare const TREE_SITTER_TABLES: Readonly<Record<string, TreeSitterTableRow>>;
export declare const getTreeSitterTable: (id: string) => TreeSitterTableRow | undefined;
export { GO_TREE_SITTER_TABLE } from "./go";
export { PYTHON_TREE_SITTER_TABLE } from "./python";
export { RUBY_TREE_SITTER_TABLE } from "./ruby";
