import { type Location } from "../engine/schema";
import type { EngineProvider } from "../engine/open";
export declare const YAML_PARSER_ASSET: {
    readonly package: "yaml";
    readonly version: "2.9.1";
    readonly license: "ISC";
};
export interface YamlPathFact {
    readonly file: string;
    readonly name: string;
    readonly qualifiedName: string;
    readonly kind: "yaml-key" | "yaml-item";
    readonly location: Location;
    readonly parentId?: string;
}
export interface YamlFileFacts {
    readonly file: string;
    readonly declarations: readonly YamlPathFact[];
    readonly errors: readonly string[];
    readonly unknownPaths: readonly {
        readonly line?: number;
        readonly detail: string;
    }[];
}
export declare const yamlFactsKey: import("../querying").FactKey<YamlFileFacts>;
export interface YamlOptions {
    readonly globs?: readonly string[];
    readonly excludedDirectories?: readonly string[];
}
export declare const yaml: (options?: YamlOptions) => EngineProvider;
