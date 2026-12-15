/** Purpose: Extract normalized syntactic signatures from Rust function AST nodes. */
import type { RustSyntaxNode } from "../syntax";
export declare const normalizeFragment: (text: string) => string;
/** Returns a single-line `(params) -> Ret` or `(params)` syntactic signature for Rust function declarations. */
export declare const rustFunctionSignature: (node: RustSyntaxNode) => string | undefined;
