/** Purpose: Describe the parser surface the Rust provider reads, so callers inject their own tree-sitter. */
import { type QueryContext } from "../querying";
/** The part of a web-tree-sitter `Node` the provider reads; the real node satisfies it structurally. */
export interface RustSyntaxNode {
    readonly type: string;
    readonly text: string;
    readonly hasError: boolean;
    readonly startPosition: {
        readonly row: number;
        readonly column: number;
    };
    /** Optional so mock parsers still satisfy the interface; tree-sitter's is 0-based with an exclusive column. */
    readonly endPosition?: {
        readonly row: number;
        readonly column: number;
    };
    readonly namedChildren: readonly RustSyntaxNode[];
    readonly children: readonly RustSyntaxNode[];
    childForFieldName(name: string): RustSyntaxNode | null;
}
export interface RustSyntaxTree {
    readonly rootNode: RustSyntaxNode;
    delete?(): void;
}
/**
 * A synchronous parser with the Rust grammar already loaded. A web-tree-sitter `Parser` satisfies it after the
 * caller awaits `Parser.init()` and `Language.load(...)`; the engine runs synchronously, so loading stays with the caller.
 */
export interface RustParser {
    parse(source: string): RustSyntaxTree | null;
}
/** One parse result per distinct captured source text across the provider's fact queries; call `dispose()` to free WASM trees. */
export declare const cachedRustParser: (parser: RustParser, fallbackToEmptyTree?: boolean) => RustParser & {
    dispose(): void;
};
/** Strips line and nested block comments outside string and char literals, preserving lifetimes. */
export declare const withoutComments: (value: string) => string;
/** Splits comma-separated attribute arguments at bracket depth 0, respecting string and char literals. */
export declare const splitTopLevel: (value: string) => string[];
/** Accepts either full `#[...]` / `#![...]` attribute text or inner attribute content. */
export declare const attrPath: (attributeOrContent: string) => string;
/** Canonical U6 cfg-test predicate: `cfg(test)` and `cfg(all/any(..., test, ...))`; NEVER `#[test]` or `cfg(not(test))`. */
export declare const isPositiveCfgTest: (attributeOrContent: string) => boolean;
/** True for `isPositiveCfgTest` OR plain `#[test]` / `#[*::test]` (used by `itemsOf` and `prodLineCount`). */
export declare const isTestAttribute: (attributeOrContent: string) => boolean;
/** Reads one population file; the provider records recovered parse errors as file-scoped limits. */
export declare const parseRust: (parser: RustParser, context: QueryContext, filePath: string) => RustSyntaxNode;
/** Parses one file and releases the underlying WASM syntax tree once `read` finishes. */
export declare const withParsedRust: <T>(parser: RustParser, context: QueryContext, filePath: string, read: (root: RustSyntaxNode) => T) => T;
/** Returns the 1-based line and column of a node, as TypeScript facts do. */
export declare const positionOf: (node: RustSyntaxNode) => {
    readonly line: number;
    readonly column: number;
};
/** The 1-based end line and the 1-based column after the last character, when the parser reports one. */
export declare const endOf: (node: RustSyntaxNode) => {
    readonly endLine?: number;
    readonly endColumn?: number;
};
/** The node's start, plus its end when `ends` asks for it. */
export declare const spanOf: (node: RustSyntaxNode, ends: boolean, start?: RustSyntaxNode) => {
    endLine?: number;
    endColumn?: number;
    line: number;
    column: number;
};
/** An item with the text of its preceding outer attributes; `test` marks `#[cfg(test)]` and `#[test]` code. */
export interface RustItem {
    readonly node: RustSyntaxNode;
    readonly attributes: readonly string[];
    readonly outerAnchor?: RustSyntaxNode;
    readonly test: boolean;
}
/**
 * Lists the items under `parent`, skipping comments and attributes. `test` is true when `isTestAttribute` matches
 * any outer attribute on the item or any inner attribute on the container.
 */
export declare const itemsOf: (parent: RustSyntaxNode) => readonly RustItem[];
