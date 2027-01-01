/** Purpose: Collect captured TypeScript sources and their extensions as one provider. */
import path from "node:path";

import { SOURCE_SELECTION_VERSION, isExcludedDirectory } from "../core/source-globs";
import {
  collectFactCatalog, sourceTreeFactsKey, sourceTreeQuery,
  type FactCatalog, type QuerySession, type ReviewSourceTree,
} from "../querying";
import { acquireQuerySession, hostForSession, withQuerySession } from "../querying/ts7-session";
import { collectImportTree } from "../querying/source-tree";
import type { SnapshotFileSystem } from "../snapshot/filesystem";
import { canonicalConfigKey } from "./cache";
import { compilerIdentity, typescriptFactsVersion, typescriptProviderKey } from "./compiler-identity";
import { collectExtensions, extensionIds, queryOf, supportSourceRequests } from "./extensions";
import { normaliseSourceTree } from "./normalise-source-tree";
import {
  contextFlags, contextFor, excluded, isDeclarationFile, isExcludedPath, providerGlobs, sourcesOf, universeOf,
  type EngineProvider,
} from "./provider";
import type { Limit } from "./schema";
import type { TypeScriptProviderOptions } from "./typescript-options";

const sourcePathVisible = (files: SnapshotFileSystem, excludedPaths: readonly string[]): SnapshotFileSystem => {
  if (excludedPaths.length === 0) return files;
  const hidden = (absolutePath: string): boolean => {
    const relative = files.relative(absolutePath);
    if (relative === undefined) return false;
    const link = files.snapshot.links[relative];
    return isExcludedPath(relative, excludedPaths) || (link !== undefined && isExcludedPath(link, excludedPaths));
  };
  return new Proxy(files, {
    get(target, property) {
      if (property === "text") return (file: string) => hidden(file) ? undefined : target.text(file);
      if (property === "provenance") {
        const provenance = target.provenance;
        return { ...provenance, limits: provenance.limits.filter(({ path: file }) => !isExcludedPath(file, excludedPaths)) };
      }
      if (property === "fileExists") return (file: string) => !hidden(file) && target.fileExists(file);
      if (property === "readFile") return (file: string) => hidden(file) ? undefined : target.readFile(file);
      if (property === "listFiles") return () => target.listFiles().filter((file) => !hidden(file));
      if (property === "directoryExists") return (directory: string) => !hidden(directory) && target.directoryExists(directory);
      if (property === "exists") return (entry: string) => !hidden(entry) && target.exists(entry);
      if (property === "realpath") return (entry: string) => {
        if (hidden(entry)) return path.resolve(target.root, entry);
        const real = target.realpath(entry);
        return hidden(real) ? path.resolve(target.root, entry) : real;
      };
      if (property === "readDirectory") return (directory: string) => {
        if (hidden(directory)) return [];
        const base = target.relative(directory) ?? "";
        return target.readDirectory(directory).filter(({ name }) =>
          !hidden(base === "" ? name : path.posix.join(base, name)));
      };
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
};

const declarationRootsOf = (files: SnapshotFileSystem, skip: readonly string[]): string[] =>
  files.listFiles()
    .filter((filePath) => isDeclarationFile(filePath) && files.text(filePath) !== undefined &&
      !isExcludedDirectory(path.posix.dirname(filePath), skip))
    .sort();

export type TypeScriptScopeOptions = Omit<TypeScriptProviderOptions, "mode"> & {
  readonly mode?: "review";
  readonly extraRoots?: readonly string[];
};

export interface TypeScriptScope {
  readonly provider: EngineProvider;
  readonly query: () => QuerySession;
}

const assertScope = Symbol("assertTypeScriptScope");

type BoundProvider = EngineProvider & { readonly [assertScope]?: (files: SnapshotFileSystem) => void };

/** A cache hit skips collect(), so the input check must run before the cache lookup. */
export const validateScope = (provider: BoundProvider, files: SnapshotFileSystem): void =>
  provider[assertScope]?.(files);

export const isScoped = (provider: BoundProvider): boolean => assertScope in provider;

const configure = (
  options: TypeScriptProviderOptions, scope?: { files: SnapshotFileSystem; extraRoots: readonly string[] },
) => {
  const globs = options.globs ?? providerGlobs.typescript;
  const skip = options.excludedDirectories ?? excluded;
  const excludedPaths = options.excludePaths ?? [];
  const extensions = options.extensions ?? [];
  const review = options.mode === "review";
  const importsOnly = options.mode === "imports";
  if (importsOnly && (extensions.length || options.includeSymbolRelations)) {
    throw new Error("TypeScript imports mode cannot collect extensions or symbol relations.");
  }
  const flags = { ...contextFlags, includeSymbolRelations: options.includeSymbolRelations ?? contextFlags.includeSymbolRelations };
  const configuredExtensions = extensionIds(extensions);
  const identity = compilerIdentity();
  const configKey = identity === undefined || configuredExtensions === undefined ? undefined : canonicalConfigKey({
    excludedDirectories: skip, excludePaths: excludedPaths, extensions: configuredExtensions,
    compilerIdentity: identity, factsVersion: typescriptFactsVersion, flags, globs, mode: options.mode,
    name: typescriptProviderKey, selectionVersion: SOURCE_SELECTION_VERSION, tsconfig: options.tsconfig,
    ...(scope && { reportScope: 1, extraRoots: scope.extraRoots }),
  });
  const prepare = (originalFiles: SnapshotFileSystem) => {
    const files = sourcePathVisible(originalFiles, excludedPaths);
    const sourceModules = sourcesOf(files, globs, skip, excludedPaths);
    const supportRequests = supportSourceRequests(extensions, files);
    let tsconfig = options.tsconfig;
    if (tsconfig === undefined && review) {
      tsconfig = ["tsconfig.json", "jsconfig.json"].find((file) => files.text(file) !== undefined);
    }
    if (tsconfig === undefined && scope) throw new Error("TypeScript report config was not captured.");
    if (tsconfig === undefined && !review) throw new Error("A tsconfig is required outside TypeScript review mode.");
    const extra = scope?.extraRoots.filter((file) => {
      const relative = files.relative(file);
      return relative !== undefined && !isExcludedDirectory(path.posix.dirname(relative), skip);
    }) ?? [];
    const supportPaths = [...supportRequests.map(({ file }) => file), ...extra];
    const declarationPaths = review ? declarationRootsOf(files, skip) : [];
    return { files, sourceModules, supportRequests, tsconfig, review, importsOnly, supportPaths, declarationPaths, requireValidConfig: !!scope };
  };
  let active = true;
  let ready: { input: ReturnType<typeof prepare>; lease: ReturnType<typeof acquireQuerySession> } | undefined;
  let failure: { error: unknown } | undefined;
  const check = (files: SnapshotFileSystem): void => {
    if (!scope || !active) throw new Error("TypeScript scope is closed.");
    if (scope.files !== files) throw new Error("TypeScript scope belongs to a different capture.");
  };
  const ensure = (files: SnapshotFileSystem) => {
    check(files);
    if (failure) throw failure.error;
    if (ready) return ready;
    try {
      const input = prepare(files);
      ready = { input, lease: acquireQuerySession(input) };
      return ready;
    } catch (error) {
      failure = { error };
      throw error;
    }
  };
  const provider: BoundProvider = {
    ...(scope && { [assertScope]: check }),
    collect(originalFiles) {
      const bound = scope && ensure(originalFiles);
      const input = bound?.input ?? prepare(originalFiles);
      const { files, sourceModules, supportRequests, tsconfig } = input;
      const collect = (session: QuerySession) => {
        const host = hostForSession(session);
        const context = contextFor(files, sourceModules, session, review, flags);
        const collectFull = () => {
          const treeCatalog = collectFactCatalog(context, [sourceTreeQuery]);
          const tree: ReviewSourceTree | undefined = treeCatalog.read(sourceTreeFactsKey)[0];
          if (!tree) throw new Error("TypeScript source-tree query did not produce its captured tree.");
          const queries = extensions.map(queryOf);
          if (queries.some(({ key }) => key.id === sourceTreeQuery.key.id)) throw new Error(`Duplicate fact query key: ${sourceTreeQuery.key.id}`);
          const collection = !queries.length ? undefined : {
            session, tree, sourceFor: session.sourceFor, pathOf: session.pathOf, relative: session.relative,
            positionOf: session.positionOf, declarationAt: session.declarationAt, syntacticDiagnostics: session.syntacticDiagnostics,
          };
          const extensionCatalog = collectFactCatalog({ ...context, typescript: collection }, queries);
          const catalog: FactCatalog = {
            ...treeCatalog,
            has: (key) => treeCatalog.has(key) || extensionCatalog.has(key),
            read: (key) => treeCatalog.has(key) ? treeCatalog.read(key) : extensionCatalog.read(key),
          };
          const extensionFailures = supportRequests.flatMap((request) => host.supportFailures
            .filter(({ file }) => file === request.file)
            .map(({ detail, file }) => ({ detail, extension: request.extension, file })));
          const baseOutput = collectExtensions(extensions, catalog, normaliseSourceTree("typescript", tree), extensionFailures);
          return { tree, catalog, factKeys: [sourceTreeQuery.key, ...queries.map(({ key }) => key)], baseOutput };
        };
        const collectImports = () => {
          const tree = collectImportTree(context);
          return { tree, catalog: collectFactCatalog(context, []), factKeys: [], baseOutput: normaliseSourceTree("typescript", tree) };
        };
        const { tree, catalog, factKeys, baseOutput } = importsOnly ? collectImports() : collectFull();
        const tsconfigError = review ? host.configError : undefined;
        const limitFamilies = new Map(baseOutput.limitFamilies);
        const limits = [...baseOutput.limits];
        if (tsconfigError !== undefined && tsconfig !== undefined) {
          const limit: Limit = {
            detail: `Invalid TypeScript config (${tsconfig}): ${tsconfigError}`,
            kind: "parse-error", location: { file: tsconfig }, provider: "typescript",
          };
          limitFamilies.set(limit, [...baseOutput.collected]);
          limits.push(limit);
        }
        const universe = universeOf(files, globs, skip, excludedPaths);
        const missingImport = (file: string, detail: string, line?: number): void => {
          const limit: Limit = {
            detail, kind: "not-collected", location: { file, ...(line === undefined ? {} : { line }) },
            provider: "typescript", relation: "imports",
          };
          limitFamilies.set(limit, ["imports", "site:import"]);
          limits.push(limit);
        };
        for (const { file, detail } of host.resolutionLimitsFor(tree.externalImports)) missingImport(file, detail);
        for (const file of universe) {
          if (isDeclarationFile(file) && files.text(file) !== undefined) {
            missingImport(file, "Declaration files supply types only. Their imports were not collected.");
          }
        }
        for (const { filePath } of tree.modules) {
          const source = host.syntaxFor(filePath);
          if (source === undefined) throw new Error(`Checked source is not loaded: ${filePath}`);
          for (const ref of [...source.referencedFiles, ...source.typeReferenceDirectives, ...source.libReferenceDirectives]) {
            missingImport(filePath, `Triple-slash reference '${ref.fileName}' was not followed`, source.getLineAndCharacterOfPosition(ref.pos).line + 1);
          }
          const leading = source.text.slice(0, source.statements[0]?.getStart(source) ?? source.end);
          for (const match of leading.matchAll(/^\s*\/\/\/\s*<amd-dependency\b[^>]*\bpath=["']([^"']+)["']/gmu)) {
            missingImport(filePath, `AMD dependency '${match[1]}' was not followed`);
          }
        }
        return {
          catalog,
          factKeys,
          output: { ...baseOutput, limitFamilies, limits, universe },
        };
      };
      if (bound) return collect(bound.lease.session);
      return withQuerySession(input, collect);
    },
    configKey,
    excludedDirectories: skip,
    fatalOnError: review && !scope,
    name: "typescript",
    sourceGlobs: globs,
    sources(files) {
      if (scope) check(files);
      return universeOf(sourcePathVisible(files, excludedPaths), globs, skip, excludedPaths);
    },
  };
  return {
    provider,
    query: () => ensure(scope!.files).lease.session,
    close() {
      active = false;
      const lease = ready?.lease;
      ready = undefined;
      lease?.close();
    },
  };
};

export const typescript = (options: TypeScriptProviderOptions): EngineProvider => configure(options).provider;

export const withTypeScriptScope = <T>(
  files: SnapshotFileSystem, options: TypeScriptScopeOptions, run: (scope: TypeScriptScope) => T,
): T => {
  const { extraRoots = [], ...settings } = options;
  const { provider, query, close } = configure({ ...settings, mode: "review" }, { files, extraRoots: [...new Set(extraRoots)].sort() });
  try {
    const result = run({ provider, query });
    if (typeof (result as { then?: unknown } | null)?.then === "function") {
      throw new Error("TypeScript scopes require a synchronous callback.");
    }
    return result;
  } finally {
    close();
  }
};
