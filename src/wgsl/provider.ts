/** Purpose: Collect the WGSL query catalog and normalized output for the engine provider registry. */
import { collectFactCatalog, type FactCatalog, type QueryContext } from "../querying";
import type { ProviderOutput } from "../engine/store";
import { canonicalConfigKey } from "../engine/cache";
import { SOURCE_SELECTION_VERSION, filesForPattern, uncapturedForPatterns } from "../core/source-globs";
import type { SnapshotFileSystem } from "../snapshot";
import type { EngineProvider } from "../engine/open";

import { createWgslFactsQuery, wgslFactsKey } from "./facts";
import type { WgslParser } from "./bridge";
import { normaliseWgsl } from "./normalise";
import type { WgslComposeRule } from "./compose";

const defaultGlobs = ["**/*.{wgsl,wesl}"] as const;
const defaultExcludedDirectories = ["dist", "target"] as const;
const contextFlags = {
  collectCommonJs: true, includeEndPositions: true, includeHeritageKinds: true, includeNestedDeclarations: true,
  includeOutOfScopeEdges: true, includeSymbolRelations: true, includeTypeImportEdges: true,
  layers: [] as const, sourceRoots: ["."] as const,
};

export interface WgslProviderOptions {
  readonly parser: WgslParser;
  readonly parserKey?: string;
  readonly globs?: readonly string[];
  readonly excludedDirectories?: readonly string[];
  readonly weslRoot?: string;
  readonly compose?: readonly WgslComposeRule[];
}

export type { WgslComposeRule, WgslPreambleSource } from "./compose";

const universeOf = (files: SnapshotFileSystem, globs: readonly string[], excluded: readonly string[]): string[] => {
  return [...new Set([
    ...globs.flatMap((glob) => filesForPattern(files, glob, excluded)),
    ...uncapturedForPatterns(files, globs, excluded),
  ])].sort();
};

/** WGSL provider over the snapshot's complete configured source universe. */
export const wgsl = (options: WgslProviderOptions): EngineProvider => {
  const globs = options.globs ?? defaultGlobs;
  const excluded = options.excludedDirectories ?? defaultExcludedDirectories;
  const parserKey = options.parserKey ?? options.parser.key;
  return {
    collect(files) {
      const universe = universeOf(files, globs, excluded);
      const sourceModules = [...new Set(globs.flatMap((glob) => filesForPattern(files, glob, excluded)))].sort()
        .map((filePath) => ({ filePath, kind: "production" as const }));
      const context: QueryContext = {
        ...contextFlags, files, session: undefined, rootDirectory: files.root, sourceModules,
      };
      return collectWgslProvider(context, options.parser, universe, options.weslRoot, options.compose ?? []);
    },
    configKey: canonicalConfigKey({
      compose: options.compose ?? [], excludedDirectories: excluded, factsVersion: 7, globs, name: "wgsl", parserKey,
      selectionVersion: SOURCE_SELECTION_VERSION,
      ...(options.weslRoot === undefined ? {} : { weslRoot: options.weslRoot }),
    }),
    excludedDirectories: excluded,
    name: "wgsl",
    sourceGlobs: globs,
    sources: (files) => universeOf(files, globs, excluded),
  };
};

interface WgslProviderResult {
  readonly catalog: FactCatalog;
  readonly factKeys: readonly [typeof wgslFactsKey];
  readonly output: ProviderOutput;
}

/** The engine registry owns file selection; this collector owns WGSL facts and their normalization. */
const collectWgslProvider = (
  context: QueryContext,
  parser: WgslParser,
  universe: readonly string[],
  weslRoot?: string,
  compose: readonly WgslComposeRule[] = [],
): WgslProviderResult => {
  const query = createWgslFactsQuery(parser, weslRoot, compose);
  const catalog = collectFactCatalog(context, [query]);
  return {
    catalog,
    factKeys: [query.key],
    output: normaliseWgsl(catalog.read(wgslFactsKey)[0], universe, { weslRoot }),
  };
};
