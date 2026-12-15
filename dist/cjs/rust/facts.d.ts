/** Purpose: Collect declaration, test-module and string-literal facts from Rust syntax trees. */
import type { SourceModuleAst } from "../querying";
import { type RustSyntaxNode } from "./syntax";
/** A string literal; `inMacro` marks literals inside macro arguments, such as `format!` and `query!`. */
export interface RustStringLiteralFact {
    readonly kind: "string-literal";
    readonly filePath: string;
    readonly line: number;
    readonly column: number;
    readonly endLine?: number;
    readonly endColumn?: number;
    /** The text between the quotes, with escapes unprocessed; raw strings and byte strings lose their delimiters. */
    readonly text: string;
    readonly inMacro: boolean;
    /** Inside an item marked `#[cfg(test)]` or `#[test]`; file-level only, so a `mod tests;` file is not marked. */
    readonly inTestCode: boolean;
}
/** A `#[cfg(test)] mod`; `inline` is true for `mod tests { … }` and false for `mod tests;` in its own file. */
export interface RustTestModuleFact {
    readonly kind: "test-module";
    readonly filePath: string;
    readonly line: number;
    readonly column: number;
    readonly endLine?: number;
    readonly endColumn?: number;
    readonly inline: boolean;
}
export type RustSyntaxFact = RustStringLiteralFact | RustTestModuleFact;
/** Declarations at file level; `exported` is exactly `pub`, so `pub(crate)` and `pub(super)` items are not exported. */
export declare const moduleAst: (root: RustSyntaxNode, filePath: string, ends?: boolean, attributeAnchoredSpans?: boolean) => SourceModuleAst;
/** Collects string literals and `#[cfg(test)]` modules in document order, descending into macro arguments. */
export declare const syntaxFacts: (node: RustSyntaxNode, filePath: string, ends?: boolean, inTestCode?: boolean, inMacro?: boolean) => readonly RustSyntaxFact[];
