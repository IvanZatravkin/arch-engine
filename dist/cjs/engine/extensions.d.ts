/** Purpose: Extension contracts, cache-key descriptors, and provider normalisation for custom engine fact queries. */
import type { FactCatalog, FactQuery } from "../querying";
import type { SnapshotFileSystem } from "../snapshot";
import type { Entity, Limit, LimitScope, Relation } from "./schema";
import type { ProviderOutput } from "./store";
export interface EngineExtensionOutput {
    readonly entities: readonly Entity[];
    readonly relations: readonly Relation[];
    readonly families: readonly string[];
    readonly limits?: readonly ProviderOutput["limits"][number][];
    readonly limitScopes?: ReadonlyMap<Limit, LimitScope>;
}
export interface EngineExtension {
    readonly query: FactQuery<unknown>;
    /** Stable description of this normaliser's behavior; omit it to disable store reuse for its provider. */
    readonly cacheKey?: string;
    readonly normalise: (catalog: FactCatalog, base: ProviderOutput) => EngineExtensionOutput;
    readonly supportSources?: (files: SnapshotFileSystem) => readonly string[];
}
export type EngineExtensionInput = EngineExtension | FactQuery<unknown>;
export declare const engineExtension: <TFact>(query: FactQuery<TFact>, normalise: (facts: readonly TFact[], base: ProviderOutput) => EngineExtensionOutput, cacheKey?: string, supportSources?: (files: SnapshotFileSystem) => readonly string[]) => EngineExtension;
export declare const queryOf: (extension: EngineExtensionInput) => FactQuery<unknown>;
export declare const supportSourceRequests: (extensions: readonly EngineExtensionInput[], files: SnapshotFileSystem) => readonly {
    readonly extension: EngineExtension;
    readonly file: string;
}[];
export declare const extensionIds: (extensions?: readonly EngineExtensionInput[]) => readonly (readonly string[])[] | undefined;
export interface SupportSourceFailure {
    readonly extension: EngineExtension;
    readonly file: string;
    readonly detail: string;
}
export declare const collectExtensions: (extensions: readonly EngineExtensionInput[], catalog: FactCatalog, base: ProviderOutput, supportFailures?: readonly SupportSourceFailure[]) => ProviderOutput;
