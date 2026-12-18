/** Purpose: Registry of self-contained tree-sitter language tables. */
import type { TreeSitterTableRow } from "../types";

import { GO_TREE_SITTER_TABLE } from "./go";
import { PYTHON_TREE_SITTER_TABLE } from "./python";
import { RUBY_TREE_SITTER_TABLE } from "./ruby";

export const TREE_SITTER_TABLES: Readonly<Record<string, TreeSitterTableRow>> = {
  go: GO_TREE_SITTER_TABLE,
  python: PYTHON_TREE_SITTER_TABLE,
  ruby: RUBY_TREE_SITTER_TABLE,
};

export const getTreeSitterTable = (id: string): TreeSitterTableRow | undefined => TREE_SITTER_TABLES[id];

export { GO_TREE_SITTER_TABLE } from "./go";
export { PYTHON_TREE_SITTER_TABLE } from "./python";
export { RUBY_TREE_SITTER_TABLE } from "./ruby";
