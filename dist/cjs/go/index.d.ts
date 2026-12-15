import { type Location } from "../engine/schema";
import type { EngineProvider } from "../engine/open";
import { type GoParser } from "./syntax";
export declare const GO_PARSER_ASSET: {
    readonly package: "tree-sitter-go";
    readonly version: "0.25.0";
    readonly license: "MIT";
    readonly files: readonly ["tree-sitter-go.wasm", "queries/tags.scm"];
};
export interface GoFact {
    readonly file: string;
    readonly name: string;
    readonly qualifiedName: string;
    readonly kind: string;
    readonly entityKind: "declaration" | "member";
    readonly location: Location;
    readonly parentQualifiedName?: string;
    readonly parentLocation?: Location;
}
export interface GoFileFacts {
    readonly file: string;
    readonly declarations: readonly GoFact[];
    readonly error?: string;
}
export declare const goFactsKey: import("../querying").FactKey<GoFileFacts>;
export interface GoOptions {
    readonly parser: GoParser;
    /** Identity of both the WASM grammar and the packaged tags query; omitted keys disable store reuse. */
    readonly parserKey?: string;
    readonly globs?: readonly string[];
    readonly excludedDirectories?: readonly string[];
}
export declare const go: (options: GoOptions) => EngineProvider;
export { createGoParser } from "./syntax";
export type { GoParser } from "./syntax";
