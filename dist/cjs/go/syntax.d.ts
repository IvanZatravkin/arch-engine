/** Purpose: Adapt an initialized Go tree-sitter parser and its packaged tags query. */
import { type Node, type Parser, type Tree } from "web-tree-sitter";
export interface GoDefinitionCapture {
    readonly kind: string;
    readonly name: string;
    readonly node: Node;
}
export interface GoParser {
    parse(source: string): Tree | null;
    definitions(root: Node): readonly GoDefinitionCapture[];
}
/** The host supplies the packaged `queries/tags.scm`; collectors never read parser assets from disk. */
export declare const createGoParser: (parser: Parser, tagsQuery: string) => GoParser;
