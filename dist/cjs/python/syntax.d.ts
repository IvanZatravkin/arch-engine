/** Purpose: Adapt an initialized Python tree-sitter parser and its packaged tags query. */
import { type Node, type Parser, type Tree } from "web-tree-sitter";
export interface PythonDefinitionCapture {
    readonly kind: string;
    readonly name: string;
    readonly node: Node;
}
export interface PythonParser {
    parse(source: string): Tree | null;
    definitions(root: Node): readonly PythonDefinitionCapture[];
}
/** The host supplies the packaged `queries/tags.scm`; collectors never read parser assets from disk. */
export declare const createPythonParser: (parser: Parser, tagsQuery: string) => PythonParser;
