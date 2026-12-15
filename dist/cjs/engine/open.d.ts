/** Purpose: Open an engine: one catalog per provider over the run's whole declared universe, joined into one store. */
import type { FactCatalog, FactKey } from "../querying";
import { SnapshotFileSystem, type FactProvenance } from "../snapshot/filesystem";
import type { SnapshotInput } from "../snapshot/snapshot";
import { type StoreCache } from "./cache";
import { type EngineProvider, type EngineProviderName } from "./provider";
export { isProviderSource, providerGlobs } from "./provider";
export { rust } from "./rust-provider";
export { typescript } from "./typescript";
export type { EngineProviderName, EngineProvider } from "./provider";
import { Query } from "./query";
import type { Evaluation } from "./evaluate";
import type { Entity, EntityKind, Limit, Relation, RelationKind } from "./schema";
import type { QueryJson } from "./steps";
import type { Store } from "./store";
/** Thrown by a provider that cannot start, such as Rust without its parser; recorded as `not-collected`. */
export declare class ProviderUnavailable extends Error {
}
/** A provider the host could not start; its sources still count, so queries over them answer `not-collected`, never zero. */
export declare const unavailable: (name: EngineProviderName, reason: string) => EngineProvider;
/** Everything the run collected, so a caller can count what its queries leave out. */
export interface Graph {
    readonly snapshot: FactProvenance["snapshot"];
    entities(kind: EntityKind): readonly Entity[];
    relations(kinds: readonly RelationKind[]): readonly Relation[];
}
export interface Engine {
    readonly graph: Graph;
    /** The same engine, with every evaluation its queries run reported to `observer`. */
    watch(observer: (evaluation: Evaluation) => void): Engine;
    query(): Query;
    fromJSON(json: string | QueryJson | readonly unknown[]): Query;
    /** The raw facts of an extension query, or of a provider's own queries. */
    facts<TFact>(key: FactKey<TFact>): readonly TFact[];
}
export declare const readLimits: (engine: Engine, provider?: EngineProviderName) => readonly Limit[];
export declare const engineOver: (store: Store, catalogs: readonly FactCatalog[], observer?: (evaluation: Evaluation) => void) => Engine;
export interface EngineOptions {
    readonly providers: readonly EngineProvider[];
    /** "installed" lets the compiler read installed package types; the default reads the snapshot alone. */
    readonly dependencyTypes?: "installed";
    /** Caller-supplied store cache, or `false` to disable caching; defaults to the per-process in-memory cache. */
    readonly cache?: StoreCache | false;
    /** Optional directory for on-disk store cache, never inside the analysed repository. */
    readonly cacheDirectory?: string;
    /** Actual checkout root; required with `cacheDirectory` because Git snapshots have no filesystem root. */
    readonly cacheRepositoryRoot?: string;
}
export declare const openEngine: (input: SnapshotInput | SnapshotFileSystem, options: EngineOptions) => Engine;
