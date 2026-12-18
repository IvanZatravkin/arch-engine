/** Purpose: Define provider contracts and shared snapshot scope for engine providers. */
import path from "node:path";

import { filesForPattern, globRegex, isExcludedDirectory } from "../core/source-globs";
import { LANGUAGE_REGISTRY, getLanguage, type LanguageCollectorKind } from "../languages";
import type { FactCatalog, FactKey, QueryContext, SourceModuleInput } from "../querying";
import { isExcludedPath } from "../querying/project-options";
import type { SnapshotFileSystem } from "../snapshot/filesystem";
import type { EngineExtensionInput } from "./extensions";
import type { ProviderOutput } from "./store";

/** One language's collection over a snapshot. The engine joins providers; it never narrows what they collect. */
export type BuiltInProviderName = Extract<(typeof LANGUAGE_REGISTRY)[number], { readonly collector: Exclude<LanguageCollectorKind, "none"> }>["id"];
export type EngineProviderName = BuiltInProviderName | (string & {});

export const excluded = ["dist", "target"];
export const providerGlobs: Readonly<Record<EngineProviderName, readonly string[]>> = Object.fromEntries(
  LANGUAGE_REGISTRY.map((entry) => [entry.id, entry.sourceGlobs]),
) as Readonly<Record<EngineProviderName, readonly string[]>>;

export const isDeclarationFile = (filePath: string): boolean => /\.d\.[cm]?ts$/u.test(filePath);

export { isExcludedPath };

export const isProviderInput = (name: EngineProviderName, filePath: string): boolean =>
  (providerGlobs[name] ?? getLanguage(name)?.sourceGlobs ?? []).some((glob) => globRegex(glob).test(filePath)) &&
  !isExcludedDirectory(path.posix.dirname(filePath), excluded);

export const isProviderSource = (name: EngineProviderName, filePath: string): boolean =>
  isProviderInput(name, filePath) && (name !== "typescript" || !isDeclarationFile(filePath));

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

export const contextFlags = {
  collectCommonJs: true, includeEndPositions: true, includeHeritageKinds: true, includeNestedDeclarations: true,
  includeOutOfScopeEdges: true, includeSymbolRelations: true, includeTypeImportEdges: true,
  layers: [] as readonly { name: string; root: string }[], sourceRoots: ["."] as readonly string[],
};

export const contextFor = (
  files: SnapshotFileSystem,
  sourceModules: readonly SourceModuleInput[],
  project: QueryContext["project"],
  includeReviewEvidence = false,
  flags = contextFlags,
): QueryContext & { readonly includeReviewEvidence: boolean } => ({
  ...flags, files, includeReviewEvidence, project, rootDirectory: files.root, sourceModules,
});

const moduleKind = (filePath: string): SourceModuleInput["kind"] => /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(filePath) ? "test" : "production";

export const sourcesOf = (
  files: SnapshotFileSystem,
  globs: readonly string[],
  skip: readonly string[],
  excludedPaths: readonly string[] = [],
): SourceModuleInput[] =>
  [...new Set(globs.flatMap((glob) => filesForPattern(files, glob, skip)))]
    .filter((filePath) => !isDeclarationFile(filePath) && !isExcludedPath(filePath, excludedPaths))
    .sort()
    .map((filePath) => ({ filePath, kind: moduleKind(filePath) }));

export const universeOf = (
  files: SnapshotFileSystem,
  globs: readonly string[],
  skip: readonly string[],
  excludedPaths: readonly string[] = [],
): string[] => {
  const patterns = globs.map(globRegex);
  const population = new Set([...files.listFiles(), ...files.provenance.limits.map(({ path: filePath }) => filePath)]);
  return [...population].filter((filePath) => patterns.some((pattern) => pattern.test(filePath)) &&
    !isExcludedPath(filePath, excludedPaths) &&
    !skip.some((directory) => filePath === directory || filePath.startsWith(`${directory}/`)) &&
    !isExcludedDirectory(path.posix.dirname(filePath), skip)).sort();
};
