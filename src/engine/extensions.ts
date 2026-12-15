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

export const engineExtension = <TFact>(
  query: FactQuery<TFact>,
  normalise: (facts: readonly TFact[], base: ProviderOutput) => EngineExtensionOutput,
  cacheKey?: string,
  supportSources?: (files: SnapshotFileSystem) => readonly string[],
): EngineExtension => ({
  ...(cacheKey === undefined ? {} : { cacheKey }),
  normalise: (catalog, base) => normalise(catalog.read(query.key), base),
  ...(supportSources === undefined ? {} : { supportSources }),
  query,
});

const isEngineExtension = (extension: EngineExtensionInput): extension is EngineExtension => "query" in extension && "normalise" in extension;

export const queryOf = (extension: EngineExtensionInput): FactQuery<unknown> => isEngineExtension(extension) ? extension.query : extension;

export const supportSourceRequests = (
  extensions: readonly EngineExtensionInput[],
  files: SnapshotFileSystem,
): readonly { readonly extension: EngineExtension; readonly file: string }[] => extensions.flatMap((extension) =>
  isEngineExtension(extension) ? (extension.supportSources?.(files) ?? []).map((file) => ({ extension, file })) : []);

export const extensionIds = (extensions?: readonly EngineExtensionInput[]): readonly (readonly string[])[] | undefined => {
  const result: (readonly string[])[] = [];
  for (const ext of extensions ?? []) {
    if (isEngineExtension(ext)) {
      if (ext.query.cacheKey === undefined || ext.cacheKey === undefined) return undefined;
      result.push([ext.query.key.id, ext.query.cacheKey, ext.cacheKey]);
    } else {
      if (ext.cacheKey === undefined) return undefined;
      result.push([ext.key.id, ext.cacheKey]);
    }
  }
  return result;
};

export interface SupportSourceFailure {
  readonly extension: EngineExtension;
  readonly file: string;
  readonly detail: string;
}

export const collectExtensions = (
  extensions: readonly EngineExtensionInput[],
  catalog: FactCatalog,
  base: ProviderOutput,
  supportFailures: readonly SupportSourceFailure[] = [],
): ProviderOutput => {
  const normalisers = extensions.filter(isEngineExtension);
  if (normalisers.length === 0) return base;
  const additions = normalisers.map((extension) => ({ addition: extension.normalise(catalog, base), extension }));
  const limitFamilies = new Map(base.limitFamilies);
  const limitScopes = new Map(base.limitScopes);
  const limits: Limit[] = [...base.limits];
  for (const { addition, extension } of additions) {
    for (const limit of addition.limits ?? []) {
      const scoped: Limit = { ...limit, ...(limit.provider === undefined ? { provider: base.provider } : {}) };
      limits.push(scoped);
      const scope = addition.limitScopes?.get(limit);
      if (scope === undefined) limitFamilies.set(scoped, addition.families);
      else limitScopes.set(scoped, scope);
    }
    for (const failure of supportFailures.filter(({ extension: owner }) => owner === extension)) {
      const scoped: Limit = {
        detail: `Support source ${failure.file} could not be registered: ${failure.detail}`,
        kind: "not-collected",
        location: { file: failure.file },
        provider: base.provider,
      };
      limits.push(scoped);
      limitScopes.set(scoped, { families: addition.families, paths: [failure.file] });
    }
  }
  const families = additions.flatMap(({ addition }) => addition.families);
  return {
    ...base,
    collected: new Set([...base.collected, ...families]),
    entities: [...base.entities, ...additions.flatMap(({ addition }) => addition.entities)],
    limitFamilies,
    limitScopes,
    limits,
    relations: [...base.relations, ...additions.flatMap(({ addition }) => addition.relations)],
  };
};
