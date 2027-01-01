/** Purpose: Infer Python module exports from one static __all__ assignment without evaluating code. */
import type { Node } from "web-tree-sitter";
/** Resolve Python module exports from the module's syntax tree, without evaluating it. */
export declare const pythonExports: (root: Node) => ((name: string) => boolean);
