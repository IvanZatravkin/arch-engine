import { type Location } from "../engine/schema";
import type { EngineProvider } from "../engine/open";
import { type PythonParser } from "./syntax";
export declare const PYTHON_PARSER_ASSET: {
    readonly package: "tree-sitter-python";
    readonly version: "0.25.0";
    readonly license: "MIT";
    readonly files: readonly ["tree-sitter-python.wasm", "queries/tags.scm"];
};
export interface PythonFact {
    readonly file: string;
    readonly name: string;
    readonly qualifiedName: string;
    readonly kind: string;
    readonly entityKind: "declaration" | "member";
    readonly location: Location;
    readonly parentId?: string;
}
export interface PythonFileFacts {
    readonly file: string;
    readonly declarations: readonly PythonFact[];
    readonly error?: string;
}
export declare const pythonFactsKey: import("../querying").FactKey<PythonFileFacts>;
export interface PythonOptions {
    readonly parser: PythonParser;
    /** Identity of both the WASM grammar and the packaged tags query; omitted keys disable store reuse. */
    readonly parserKey?: string;
    readonly globs?: readonly string[];
    readonly excludedDirectories?: readonly string[];
}
export declare const python: (options: PythonOptions) => EngineProvider;
export { createPythonParser } from "./syntax";
export type { PythonParser } from "./syntax";
