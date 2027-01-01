/** Purpose: Contracts for table-driven tree-sitter languages, runtimes, facts, and providers. */
import type { Language, Node, Query, QueryMatch, Tree } from "web-tree-sitter";
import type { Entity, Location, Relation } from "../engine/schema";
import type { LanguageEntry } from "../languages";
export interface TreeSitterTableRow {
    readonly language: LanguageEntry;
    readonly factsKey: string;
    readonly containerSeparator: "." | "::";
    readonly query: string;
    readonly resolver?: TreeSitterScopeResolver;
}
export interface TreeSitterScopeResolverOutput {
    readonly relations: readonly Relation[];
    readonly collected: readonly string[];
}
export interface TreeSitterScopeResolverInput {
    readonly files: Readonly<Record<string, string>>;
    readonly fileFacts: readonly TreeSitterFileFacts[];
    readonly entities: readonly Entity[];
    readonly modulesByFile: ReadonlyMap<string, Entity>;
    readonly provider: string;
}
export interface TreeSitterScopeResolver {
    readonly version: string;
    readonly collectedFamilies: readonly string[];
    extract(rootNode: Node, file: string, source: string): unknown;
    resolve(input: TreeSitterScopeResolverInput): TreeSitterScopeResolverOutput;
}
export interface TreeSitterParserLike {
    parse(source: string): Tree | null;
}
export interface TreeSitterQueryLike {
    matches(node: Node): readonly QueryMatch[];
}
export interface TreeSitterLanguageRuntime {
    readonly languageId: string;
    readonly parser: TreeSitterParserLike;
    readonly query: TreeSitterQueryLike;
    readonly grammarSha256: string;
    readonly querySha256: string;
}
export interface TreeSitterLoadOptions {
    readonly wasmPath?: string;
    readonly wasmBytes?: Uint8Array;
    readonly grammarSha256?: string;
    readonly parser?: Pick<TreeSitterParserLike, "parse"> & {
        setLanguage(language: Language | null): unknown;
    };
    readonly init?: () => Promise<void>;
    readonly loadLanguage?: (wasmPath: string) => Promise<Language>;
    readonly compileQuery?: (language: Language, source: string) => Query;
}
export interface TreeSitterProviderOptions {
    readonly runtime?: TreeSitterLanguageRuntime;
    readonly globs?: readonly string[];
    readonly excludedDirectories?: readonly string[];
}
export interface TreeSitterParentRef {
    readonly entityKind: "declaration" | "member";
    readonly qualifiedName: string;
    readonly line: number;
    readonly column: number;
}
export interface TreeSitterDefinitionFact {
    readonly kind: "definition";
    readonly entityKind: "declaration" | "member";
    readonly subkind: string;
    readonly name: string;
    readonly qualifiedName: string;
    readonly exported?: boolean;
    readonly location: Location;
    readonly parent?: TreeSitterParentRef;
    readonly ownerName?: string;
}
export interface TreeSitterSiteFact {
    readonly kind: "site";
    readonly subkind: "call" | "import" | "literal";
    readonly name?: string;
    readonly text: string;
    readonly receiver?: string;
    readonly location: Location;
    readonly parent?: TreeSitterParentRef;
}
export type TreeSitterFact = TreeSitterDefinitionFact | TreeSitterSiteFact;
export interface TreeSitterFileFacts {
    readonly file: string;
    readonly packageName?: string;
    readonly facts: readonly TreeSitterFact[];
    readonly error?: string;
    readonly resolverData?: unknown;
}
