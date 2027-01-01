/** Purpose: Open an engine: one catalog per provider over the run's whole declared universe, joined into one store. */
import type { FactCatalog, FactKey } from "../querying";
import { installedDependencyTypes } from "../snapshot/dependency-types";
import { SnapshotFileSystem, type FactProvenance } from "../snapshot/filesystem";
import type { SnapshotInput } from "../snapshot/snapshot";
import { diskStoreCache, isJsonValue } from "../snapshot/store-cache";

import {
  buildStoreFromOutputs, canonicalConfigKey, persistCachedStore, resolveCachedStore, storeCacheKey,
  type CachedCatalogEntries, type StoreCache,
} from "./cache";
import { historyEvidence } from "./history-evidence";
import { profileEvidence } from "./profile-evidence";
import { QueryError } from "./errors";
import { excluded, providerGlobs, universeOf, type EngineProvider, type EngineProviderName } from "./provider";
export { isProviderSource, providerGlobs } from "./provider";
export { rust } from "./rust-provider";
import { isScoped, validateScope } from "./typescript";
export { typescript } from "./typescript";
export type { EngineProviderName, EngineProvider } from "./provider";
import { Query } from "./query";
import type { Evaluation } from "./evaluate";
import type { Entity, EntityKind, Limit, Relation, RelationKind } from "./schema";
import type { QueryJson } from "./steps";
import type { ProviderOutput, Store } from "./store";

/** Thrown by a provider that cannot start, such as Rust without its parser; recorded as `not-collected`. */
export class ProviderUnavailable extends Error {}

/** A provider the host could not start; its sources still count, so queries over them answer `not-collected`, never zero. */
export const unavailable = (name: EngineProviderName, reason: string): EngineProvider => {
  const globs = providerGlobs[name] ?? [];
  return {
    collect() {
      throw new ProviderUnavailable(reason);
    },
    configKey: canonicalConfigKey({ name, reason, unavailable: true }),
    name,
    sourceGlobs: globs,
    excludedDirectories: excluded,
    sources: (files) => universeOf(files, globs, excluded),
  };
};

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

const engineStores = new WeakMap<Engine, Store>();

export const readLimits = (engine: Engine, provider?: EngineProviderName): readonly Limit[] =>
  (engineStores.get(engine)?.limits ?? [])
    .filter((limit) => provider === undefined || limit.provider === provider)
    .map((limit) => ({ ...limit, ...(limit.location === undefined ? {} : { location: { ...limit.location } }) }));

export const engineOver = (store: Store, catalogs: readonly FactCatalog[], observer?: (evaluation: Evaluation) => void): Engine => {
  const engine: Engine = {
    facts: <TFact>(key: FactKey<TFact>): readonly TFact[] => catalogs.flatMap((catalog) => catalog.read(key)),
    fromJSON: (json) => Query.fromJSON(store, json, observer),
    graph: { entities: (kind) => store.ofKind(kind), relations: (kinds) => store.relations(kinds), snapshot: store.provenance.snapshot },
    query: () => new Query(store, [], observer),
    watch: (watcher) => engineOver(store, catalogs, watcher),
  };
  engineStores.set(engine, store);
  return engine;
};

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

export const openEngine = (input: SnapshotInput | SnapshotFileSystem, options: EngineOptions): Engine => {
  const files = input instanceof SnapshotFileSystem ? input
    : new SnapshotFileSystem(input, options.dependencyTypes === "installed" ? installedDependencyTypes() : undefined);
  for (const provider of options.providers) validateScope(provider, files);
  const { evidence, revision } = files.snapshot;
  if (options.providers.length === 0 && evidence?.history === undefined && evidence?.profile === undefined) {
    throw new QueryError("invalid-step", "openEngine needs at least one provider.");
  }
  const cacheEnabled = options.cache !== false;
  if (options.cacheDirectory !== undefined && options.cacheRepositoryRoot === undefined) {
    throw new Error("cacheRepositoryRoot is required with cacheDirectory.");
  }
  const diskCache = !cacheEnabled || options.cacheDirectory === undefined
    ? undefined
    : diskStoreCache(options.cacheDirectory, { excludeRoots: [options.cacheRepositoryRoot!] });
  const cacheKey = cacheEnabled ? storeCacheKey(files.provenance, options.providers) : undefined;
  const customCache = options.cache !== false ? options.cache : undefined;

  if (cacheKey !== undefined) {
    const cached = resolveCachedStore(files, cacheKey, customCache, diskCache);
    if (cached !== undefined) return engineOver(cached.store, cached.catalogs);
  }

  const catalogs: FactCatalog[] = [];
  const catalogEntries: CachedCatalogEntries[] = [];
  let payloadCacheable = true;
  const outputs = options.providers.map((provider): ProviderOutput => {
    try {
      const { catalog, factKeys, output } = provider.collect(files);
      if (factKeys === undefined || catalog.uncapturedSources !== undefined) payloadCacheable = false;
      catalogs.push(catalog);
      if (cacheKey !== undefined && payloadCacheable) {
        const entries = (factKeys ?? []).filter((key) => catalog.has(key)).map((key) => [key.id, catalog.read(key)] as const);
        if (!entries.every(([, values]) => values.every((value) => isJsonValue(value)))) payloadCacheable = false;
        catalogEntries.push(entries);
      }
      return {
        ...output,
        sourceGlobs: provider.sourceGlobs ?? providerGlobs[provider.name],
        excludedDirectories: provider.excludedDirectories ?? excluded,
      };
    } catch (error) {
      if (provider.fatalOnError && !(error instanceof ProviderUnavailable)) throw error;
      if (isScoped(provider)) payloadCacheable = false;
      // A provider that cannot collect leaves its families uncollected, so queries into it say not-collected rather than zero.
      const kind = error instanceof ProviderUnavailable ? "not-collected" : "parse-error";
      return {
        collected: new Set(), entities: [], limits: [{ detail: (error as Error).message, kind, provider: provider.name }],
        provider: provider.name, relations: [], universe: provider.sources(files),
        sourceGlobs: provider.sourceGlobs ?? providerGlobs[provider.name],
        excludedDirectories: provider.excludedDirectories ?? excluded,
      };
    }
  });
  const unavailableEvidence = (provider: string, family: string, detail: string): ProviderOutput => {
    const limit: Limit = { detail, kind: "not-collected", provider };
    return { provider, collected: new Set([family]), universe: [], entities: [], relations: [], limits: [limit],
      limitFamilies: new Map([[limit, [family]]]) };
  };
  const { history, profile } = evidence ?? {};
  if (history !== undefined) {
    try {
      if (!revision || history.head !== revision) throw new Error("Captured history head does not match the source revision.");
      outputs.push(historyEvidence(history, files.listFiles()));
    } catch (error) {
      outputs.push(unavailableEvidence("git-history", "git-history-by-file", (error as Error).message));
    }
  }
  if (profile !== undefined) outputs.push(!revision || profile.revision !== revision
    ? unavailableEvidence("cpu-profile", "cpu-profile-by-function", "CPU profile revision does not match the source revision.")
    : profileEvidence(profile, outputs.filter(({ provider }) => provider === "typescript"), files.snapshot.files));
  const store = buildStoreFromOutputs(files, outputs);

  if (cacheKey !== undefined && payloadCacheable) {
    persistCachedStore(files, cacheKey, { catalogs, store }, outputs, catalogEntries, customCache, diskCache);
  }
  return engineOver(store, catalogs);
};
