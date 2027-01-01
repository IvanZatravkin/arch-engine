/** Purpose: Build an EngineProvider from a tree-sitter language table row and loaded runtime. */
import { SOURCE_SELECTION_VERSION } from "../core/source-globs";
import { canonicalConfigKey } from "../engine/cache";
import { ProviderUnavailable, type EngineProvider } from "../engine/open";
import { excluded, universeOf } from "../engine/provider";
import { collectFactCatalog, defineFactKey, type FactQuery, type QueryContext } from "../querying";
import type { SnapshotFileSystem } from "../snapshot";

import { collectTreeSitterFile } from "./collect";
import { normaliseTreeSitter } from "./normalise";
import type { TreeSitterFileFacts, TreeSitterLanguageRuntime, TreeSitterProviderOptions, TreeSitterTableRow } from "./types";

const factKeyCache = new Map<string, ReturnType<typeof defineFactKey<TreeSitterFileFacts>>>();

export const treeSitterFactsKey = (factsKey: string): ReturnType<typeof defineFactKey<TreeSitterFileFacts>> => {
  let key = factKeyCache.get(factsKey);
  if (key === undefined) {
    key = defineFactKey<TreeSitterFileFacts>(factsKey);
    factKeyCache.set(factsKey, key);
  }
  return key;
};

const contextFor = (files: SnapshotFileSystem, sourceModules: QueryContext["sourceModules"]): QueryContext => ({
  files, layers: [], session: undefined, rootDirectory: files.root, sourceModules, sourceRoots: ["."],
});

const collectQuery = (
  row: TreeSitterTableRow,
  runtime: TreeSitterLanguageRuntime,
  key: ReturnType<typeof treeSitterFactsKey>,
): FactQuery<TreeSitterFileFacts> => ({
  key,
  collect(context) {
    return context.sourceModules.flatMap(({ filePath }) => {
      const text = context.files.text(filePath);
      return text === undefined ? [] : [collectTreeSitterFile(row, runtime, filePath, text)];
    });
  },
});

export const createTreeSitterProvider = (
  row: TreeSitterTableRow,
  options?: TreeSitterProviderOptions,
): EngineProvider => {
  const globs = options?.globs ?? row.language.sourceGlobs;
  const skip = options?.excludedDirectories ?? excluded;
  const runtime = options?.runtime;
  const key = treeSitterFactsKey(row.factsKey);
  const resolverVersion = row.resolver === undefined ? "" : `:${row.resolver.version}`;
  const normaliserVersion = row.language.id === "go" ? "v3" : row.language.id === "python" ? "v2" : "v1";
  const configKey = runtime === undefined
    ? canonicalConfigKey({ name: row.language.id, selectionVersion: SOURCE_SELECTION_VERSION, unavailable: true, version: "v1" })
    : canonicalConfigKey({
      excludedDirectories: skip,
      globs,
      id: `${row.language.id}:${runtime.grammarSha256}:${runtime.querySha256}:${normaliserVersion}${resolverVersion}`,
      selectionVersion: SOURCE_SELECTION_VERSION,
    });

  return {
    collect(files) {
      if (runtime === undefined) {
        throw new ProviderUnavailable(`${row.language.displayName} tree-sitter runtime was not loaded.`);
      }
      const universe = universeOf(files, globs, skip);
      const sourceModules = universe
        .filter((filePath) => files.text(filePath) !== undefined)
        .map((filePath) => ({ filePath, kind: "production" as const }));
      const catalog = collectFactCatalog(contextFor(files, sourceModules), [collectQuery(row, runtime, key)]);
      return {
        catalog, factKeys: [key],
        output: normaliseTreeSitter(row.language.id, catalog.read(key), universe, files.snapshot.files, row.resolver),
      };
    },
    configKey,
    excludedDirectories: skip,
    name: row.language.id,
    sourceGlobs: globs,
    sources: (files) => universeOf(files, globs, skip),
  };
};
