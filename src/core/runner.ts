/** Purpose: Load one typed project, collect generic facts, and run supplied rules. */
import path from "node:path";

import type { CompilerOptions } from "ts-morph";

import {
  collectFactCatalog,
  createCodebaseModel,
  loadQueryProject,
  sourceTreeFactsKey,
  sourceTreeQuery,
  type CodebaseModel,
  type FactQuery,
  type QueryContext,
  type SourceModuleInput,
  type SourceModuleKind,
} from "../querying";
import {
  SnapshotFileSystem,
  captureDirectory,
  defaultCapture,
  installedDependencyTypes,
  type CaptureOptions,
  type SnapshotInput,
} from "../snapshot";

import { filesForPattern, globRegex, isExcludedDirectory, uncapturedForPatterns } from "./source-globs";

import type { ArchitectureFinding, ArchitectureRule } from "./index";

interface ArchitectureConfig {
  /** Defaults to true. Disabling only omits CommonJS require/import-equals observations. */
  readonly collectCommonJs?: boolean;
  readonly includeDeclarationSignatures?: boolean;
  readonly includeEndPositions?: boolean;
  readonly includeHeritageKinds?: boolean;
  readonly includeNestedDeclarations?: boolean;
  readonly includeOutOfScopeEdges?: boolean;
  readonly includeResourceEdges?: boolean;
  readonly includeSymbolRelations?: boolean;
  readonly includeTypeImportEdges?: boolean;
  /** Limits (unresolved imports, uncaptured files) are recorded as facts unless `strict` asks for the legacy throw. */
  readonly compat?: { readonly strict?: boolean };
  /** Byte limits for a directory capture; over a limit a file is left out and recorded in `model.provenance.limits`. */
  readonly captureLimits?: Pick<CaptureOptions, "maxFileBytes" | "maxTotalBytes">;
  /** "installed" gives the compiler a read-only view of installed package types; the default reads the snapshot alone. */
  readonly dependencyTypes?: "installed";
  readonly queries: readonly FactQuery<unknown>[];
  readonly tsConfigFilePath?: string;
  readonly compilerOptions?: CompilerOptions;
  readonly excludedDirectories?: readonly string[];
  readonly sourceGlobs: readonly string[];
  readonly sourceRoots: readonly string[];
  readonly layers: readonly { name: string; path: string }[];
  readonly moduleKind: (filePath: string) => SourceModuleKind;
  readonly rules: readonly ArchitectureRule[];
}

/** Any query keyed `source-tree` (the TypeScript singleton or another provider) selects source files from the globs. */
const discoversSources = (config: ArchitectureConfig): boolean =>
  config.queries.some(({ key }) => key.id === sourceTreeFactsKey.id);

const validateConfig = (config: ArchitectureConfig): void => {
  if (config.queries.length === 0) throw new Error("Architecture config must declare queries.");
  if (config.rules.length === 0) throw new Error("Architecture config must declare rules.");
  if (!discoversSources(config)) return;
  if (config.queries.includes(sourceTreeQuery) && (config.tsConfigFilePath === undefined || config.tsConfigFilePath.trim().length === 0)) {
    throw new Error("Typed architecture config must declare a non-empty tsconfig path.");
  }
  if (config.sourceGlobs.length === 0 || config.sourceGlobs.some((glob) => glob.trim().length === 0)) {
    throw new Error("Architecture config must declare non-empty source globs.");
  }
  if (config.sourceRoots.length === 0 || config.sourceRoots.some((root) => root.trim().length === 0)) {
    throw new Error("Architecture config must declare non-empty source roots.");
  }
  const names = config.layers.map(({ name }) => name);
  if (names.some((name) => name.trim().length === 0) || new Set(names).size !== names.length) {
    throw new Error("Architecture layer names must be unique and non-empty.");
  }
  if (config.layers.some(({ path: layerPath }) => layerPath.trim().length === 0)) {
    throw new Error("Architecture layer paths must be non-empty.");
  }
};

const sourceModulesFor = (files: SnapshotFileSystem, config: ArchitectureConfig): SourceModuleInput[] => {
  const selected = new Set<string>();
  for (const pattern of config.sourceGlobs) {
    for (const filePath of filesForPattern(files, pattern, config.excludedDirectories ?? [])) selected.add(filePath);
  }
  if (selected.size === 0) throw new Error("Architecture config matched no source files.");
  return [...selected].sort().map((filePath) => ({ filePath, kind: config.moduleKind(filePath) }));
};

/** The snapshot a run reads: one already taken, or a read-only capture of a directory holding what the config needs. */
const filesFor = (input: string | SnapshotInput | SnapshotFileSystem, config: ArchitectureConfig): SnapshotFileSystem => {
  if (input instanceof SnapshotFileSystem) return input;
  const dependencies = config.dependencyTypes === "installed" ? installedDependencyTypes() : undefined;
  if (typeof input !== "string") return new SnapshotFileSystem(input, dependencies);
  const sources = config.sourceGlobs.map(globRegex);
  // A glob such as `**/*.ts` also matches excluded directories; those are never sources, so they must not take the first budget.
  const required = (filePath: string) => sources.some((source) => source.test(filePath)) &&
    !isExcludedDirectory(path.posix.dirname(filePath), config.excludedDirectories ?? []);
  const inScope = (filePath: string) => !isExcludedDirectory(path.posix.dirname(filePath), config.excludedDirectories ?? []);
  const queried = (filePath: string) => inScope(filePath) && config.queries.some((query) => query.captures?.(filePath) === true);
  return new SnapshotFileSystem(captureDirectory(input, path.basename(path.resolve(input)), {
    ...config.captureLimits, capture: defaultCapture, queried, required,
  }), dependencies);
};

const collectArchitectureFacts = (
  input: string | SnapshotInput | SnapshotFileSystem,
  config: ArchitectureConfig,
): CodebaseModel => {
  validateConfig(config);
  const files = filesFor(input, config);
  const rootDirectory = files.root;
  const typed = config.queries.includes(sourceTreeQuery);
  const sourceModules = discoversSources(config) ? sourceModulesFor(files, config) : [];
  const context: QueryContext = {
    collectCommonJs: config.collectCommonJs,
    files,
    includeDeclarationSignatures: config.includeDeclarationSignatures,
    includeEndPositions: config.includeEndPositions,
    includeHeritageKinds: config.includeHeritageKinds,
    includeNestedDeclarations: config.includeNestedDeclarations,
    includeOutOfScopeEdges: config.includeOutOfScopeEdges,
    includeResourceEdges: config.includeResourceEdges,
    includeSymbolRelations: config.includeSymbolRelations,
    includeTypeImportEdges: config.includeTypeImportEdges,
    layers: config.layers.map(({ name, path: layerPath }) => ({
      name,
      root: path.resolve(rootDirectory, layerPath),
    })),
    project: typed
      ? loadQueryProject(files, config.tsConfigFilePath ?? "", sourceModules, config.compilerOptions)
      : undefined,
    rootDirectory,
    sourceModules,
    sourceRoots: config.sourceRoots,
    strict: config.compat?.strict,
    uncapturedSources: discoversSources(config)
      ? uncapturedForPatterns(files, config.sourceGlobs, config.excludedDirectories ?? [])
      : [],
  };
  const model = createCodebaseModel(collectFactCatalog(context, config.queries));
  if (config.compat?.strict) {
    const excluded = config.excludedDirectories ?? [];
    const inScope = (filePath: string) => !isExcludedDirectory(path.posix.dirname(filePath), excluded);
    const sourcePaths = discoversSources(config) ? uncapturedForPatterns(files, config.sourceGlobs, excluded) : [];
    const resolutionPaths = config.queries.includes(sourceTreeQuery)
      ? model.facts.read(sourceTreeFactsKey).flatMap((facts) => facts.unresolvedImports ?? [])
        .flatMap(({ targetFile }) => targetFile === undefined ? [] : [targetFile])
      : [];
    const queryPaths = files.provenance.limits.flatMap(({ path: filePath }) =>
      config.queries.some((query) => query.captures?.(filePath) === true) ? [filePath] : []);
    const scopedPaths = new Set([...sourcePaths, ...resolutionPaths.filter(inScope), ...queryPaths.filter(inScope)]);
    const strictLimit = files.provenance.limits.find(({ kind, path: filePath }) => kind !== "directory" && scopedPaths.has(filePath));
    if (strictLimit !== undefined) throw new Error(`Snapshot limit (${strictLimit.reason}): ${strictLimit.path}`);
  }
  return model;
};

const runArchitecture = (
  input: string | SnapshotInput | SnapshotFileSystem,
  config: ArchitectureConfig,
): readonly ArchitectureFinding[] => {
  const model = collectArchitectureFacts(input, config);
  return config.rules
    .flatMap((rule) => rule(model))
    .sort((left, right) =>
      `${left.source.filePath}:${left.source.line ?? 0}:${left.ruleId}`.localeCompare(
        `${right.source.filePath}:${right.source.line ?? 0}:${right.ruleId}`,
      ),
    );
};

export { collectArchitectureFacts, runArchitecture };
export type { ArchitectureConfig };
