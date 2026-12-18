import { LANGUAGE_REGISTRY, type LanguageCollectorKind } from "../languages";
import type { FactCatalog, FactKey, QueryContext, SourceModuleInput } from "../querying";
import { isExcludedPath } from "../querying/project-options";
import type { SnapshotFileSystem } from "../snapshot/filesystem";
import type { EngineExtensionInput } from "./extensions";
import type { ProviderOutput } from "./store";
/** One language's collection over a snapshot. The engine joins providers; it never narrows what they collect. */
export type BuiltInProviderName = Extract<(typeof LANGUAGE_REGISTRY)[number], {
    readonly collector: Exclude<LanguageCollectorKind, "none">;
}>["id"];
export type EngineProviderName = BuiltInProviderName | (string & {});
export declare const excluded: string[];
export declare const providerGlobs: Readonly<Record<EngineProviderName, readonly string[]>>;
export declare const isDeclarationFile: (filePath: string) => boolean;
export { isExcludedPath };
export declare const isProviderInput: (name: EngineProviderName, filePath: string) => boolean;
export declare const isProviderSource: (name: EngineProviderName, filePath: string) => boolean;
export interface EngineProvider {
    readonly name: EngineProviderName;
    /** The paths this provider is meant to analyze, including files hidden by capture. */
    readonly sourceGlobs?: readonly string[];
    readonly excludedDirectories?: readonly string[];
    /** Canonical configuration descriptor used to key the store cache; omit only for unconfigured custom providers. */
    readonly configKey?: string;
    /** Propagate fatal collection errors instead of recording a partial provider output. */
    readonly fatalOnError?: boolean;
    collect(files: SnapshotFileSystem): {
        readonly catalog: FactCatalog;
        readonly output: ProviderOutput;
        readonly factKeys?: readonly FactKey<unknown>[];
    };
    /** The source files the provider covers, known even when `collect` fails, so a query can tell whether a failure touches it. */
    sources(files: SnapshotFileSystem): readonly string[];
}
export interface ProviderOptions {
    /** Source globs over the snapshot; the whole declared universe, never a query's `files`. */
    readonly globs?: readonly string[];
    readonly excludedDirectories?: readonly string[];
    /** Extra fact queries, read back through `engine.facts(key)`. */
    readonly extensions?: readonly EngineExtensionInput[];
}
export declare const contextFlags: {
    collectCommonJs: boolean;
    includeEndPositions: boolean;
    includeHeritageKinds: boolean;
    includeNestedDeclarations: boolean;
    includeOutOfScopeEdges: boolean;
    includeSymbolRelations: boolean;
    includeTypeImportEdges: boolean;
    layers: readonly {
        name: string;
        root: string;
    }[];
    sourceRoots: readonly string[];
};
export declare const contextFor: (files: SnapshotFileSystem, sourceModules: readonly SourceModuleInput[], project: QueryContext["project"], includeReviewEvidence?: boolean, flags?: {
    collectCommonJs: boolean;
    includeEndPositions: boolean;
    includeHeritageKinds: boolean;
    includeNestedDeclarations: boolean;
    includeOutOfScopeEdges: boolean;
    includeSymbolRelations: boolean;
    includeTypeImportEdges: boolean;
    layers: readonly {
        name: string;
        root: string;
    }[];
    sourceRoots: readonly string[];
}) => QueryContext & {
    readonly includeReviewEvidence: boolean;
};
export declare const sourcesOf: (files: SnapshotFileSystem, globs: readonly string[], skip: readonly string[], excludedPaths?: readonly string[]) => SourceModuleInput[];
export declare const universeOf: (files: SnapshotFileSystem, globs: readonly string[], skip: readonly string[], excludedPaths?: readonly string[]) => string[];
