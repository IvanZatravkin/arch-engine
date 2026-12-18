/** Purpose: Public entry point for the shared table-driven tree-sitter layer. */
export { collectTreeSitterFile } from "./collect";
export { normaliseTreeSitter } from "./normalise";
export { createTreeSitterProvider, treeSitterFactsKey } from "./provider";
export { clearTreeSitterRuntimeCache, loadTreeSitterLanguage } from "./runtime";
export {
  GO_TREE_SITTER_TABLE, PYTHON_TREE_SITTER_TABLE, RUBY_TREE_SITTER_TABLE, TREE_SITTER_TABLES, getTreeSitterTable,
} from "./tables";
export type {
  TreeSitterDefinitionFact, TreeSitterFact, TreeSitterFileFacts, TreeSitterLanguageRuntime,
  TreeSitterLoadOptions, TreeSitterParentRef, TreeSitterParserLike, TreeSitterProviderOptions,
  TreeSitterQueryLike, TreeSitterSiteFact, TreeSitterTableRow,
} from "./types";
export { grammarWasmPath } from "./wasm";
