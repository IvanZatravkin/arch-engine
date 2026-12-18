/** Purpose: Collect captured TypeScript sources and their extensions as one provider. */
import path from "node:path";

import { ts, type Project } from "ts-morph";

import { isExcludedDirectory } from "../core/source-globs";
import {
  collectFactCatalog, loadQueryProject, registerQuerySources, sourceTreeFactsKey, sourceTreeQuery,
  type DeclRef, type FactCatalog, type FactKey, type FactQuery, type QueryContext,
  type ReviewSourceTree, type TypeScriptCollection,
} from "../querying";
import { collectDeclarationAssociations } from "../querying/declaration-evidence";
import { readCapturedConfig } from "../querying/project-options";
import { canonicalPath } from "../querying/source-resolution";
import { collectImportTree } from "../querying/source-tree";
import type { SnapshotFileSystem } from "../snapshot/filesystem";
import { canonicalConfigKey } from "./cache";
import { collectExtensions, extensionIds, queryOf, supportSourceRequests } from "./extensions";
import { normaliseSourceTree } from "./normalise-source-tree";
import {
  contextFlags, contextFor, excluded, isDeclarationFile, isExcludedPath, providerGlobs, sourcesOf, universeOf,
  type EngineProvider,
} from "./provider";
import type { Limit } from "./schema";
import type { TypeScriptProviderOptions } from "./typescript-options";

type CollectionSource = Parameters<TypeScriptCollection["pathOf"]>[0];

const sourcePathVisible = (files: SnapshotFileSystem, excludedPaths: readonly string[]): SnapshotFileSystem => {
  if (excludedPaths.length === 0) return files;
  const hidden = (absolutePath: string): boolean => {
    const relative = files.relative(absolutePath);
    return relative !== undefined && isExcludedPath(relative, excludedPaths);
  };
  return new Proxy(files, {
    get(target, property) {
      if (property === "text") return (file: string) => isExcludedPath(file, excludedPaths) ? undefined : target.text(file);
      if (property === "provenance") {
        const provenance = target.provenance;
        return { ...provenance, limits: provenance.limits.filter(({ path: file }) => !isExcludedPath(file, excludedPaths)) };
      }
      if (property === "fileExists") return (file: string) => !hidden(file) && target.fileExists(file);
      if (property === "readFile") return (file: string) => hidden(file) ? undefined : target.readFile(file);
      if (property === "listFiles") return () => target.listFiles().filter((file) => !isExcludedPath(file, excludedPaths));
      if (property === "directoryExists") return (directory: string) => !hidden(directory) && target.directoryExists(directory);
      if (property === "exists") return (entry: string) => !hidden(entry) && target.exists(entry);
      if (property === "realpath") return (entry: string) => {
        const real = target.realpath(entry);
        return hidden(real) ? path.resolve(target.root, entry) : real;
      };
      if (property === "readDirectory") return (directory: string) => {
        const base = target.relative(directory) ?? "";
        return target.readDirectory(directory).filter(({ name }) =>
          !isExcludedPath(base === "" ? name : path.posix.join(base, name), excludedPaths));
      };
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
};

const declarationOf = (node: ts.Node): { readonly declaration: ts.Declaration | ts.Expression; readonly kind: DeclRef["kind"] } | undefined => {
  if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) return { declaration: node, kind: "class" };
  if (ts.isEnumDeclaration(node)) return { declaration: node, kind: "enum" };
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) return { declaration: node, kind: "function" };
  if (ts.isInterfaceDeclaration(node)) return { declaration: node, kind: "interface" };
  if (ts.isModuleDeclaration(node)) return { declaration: node, kind: "namespace" };
  if (ts.isTypeAliasDeclaration(node)) return { declaration: node, kind: "type" };
  if (ts.isMethodDeclaration(node) || ts.isMethodSignature(node)) return { declaration: node, kind: "method" };
  if (ts.isConstructorDeclaration(node)) return { declaration: node, kind: "constructor" };
  if (ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node) ||
    ts.isPropertyDeclaration(node) || ts.isPropertySignature(node)) return { declaration: node, kind: "property" };
  if (ts.isVariableDeclaration(node)) return { declaration: node, kind: "variable" };
  return undefined;
};

const formattedDiagnostics = (files: SnapshotFileSystem, project: Project, configDiagnostics: readonly string[]): readonly string[] => [
  ...configDiagnostics,
  ...project.getProgram().getSyntacticDiagnostics().map((diagnostic) => {
    const raw: ts.Diagnostic = diagnostic.compilerObject;
    const file = raw.file === undefined ? undefined : files.relative(raw.file.fileName);
    const line = raw.file === undefined || raw.start === undefined ? undefined
      : raw.file.getLineAndCharacterOfPosition(raw.start).line + 1;
    return `${file ?? "<project>"}${line === undefined ? "" : `:${line}`}: ${ts.flattenDiagnosticMessageText(raw.messageText, " ")}`;
  }),
];

/** Review evidence already carries the declaration identities; without it they are collected only for extensions to look up. */
const declarationsOf = (files: SnapshotFileSystem, project: Project, tree: ReviewSourceTree) =>
  tree.typescriptEvidence?.declarations ?? collectDeclarationAssociations(
    tree.modules.map(({ absolutePath }) => project.getSourceFileOrThrow(absolutePath)),
    canonicalPath(files, files.root),
  ).declarations;

const typeScriptCollection = (
  files: SnapshotFileSystem,
  project: Project,
  tree: ReviewSourceTree,
  declared: ReturnType<typeof declarationsOf>,
): TypeScriptCollection => {
  const declarations = new WeakMap<object, DeclRef>();
  const refs = new Map(declared.map(({ ref }) => [`${ref.file}\0${ref.start}\0${ref.kind}`, ref]));
  const sources = new Map<string, CollectionSource>();
  const byPath = new Map<string, CollectionSource>();
  for (const source of project.getSourceFiles()) {
    const file = files.relative(source.getFilePath());
    if (file === undefined) continue;
    sources.set(file, source.compilerNode);
    byPath.set(source.getFilePath(), source.compilerNode);
    const visit = (node: ts.Node): void => {
      const matched = declarationOf(node);
      if (matched !== undefined) {
        const ref = refs.get(`${file}\0${node.getStart(source.compilerNode)}\0${matched.kind}`);
        if (ref !== undefined) {
          declarations.set(node, ref);
          const name = ts.getNameOfDeclaration(matched.declaration);
          if (name !== undefined) declarations.set(name, ref);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source.compilerNode);
  }
  const syntacticDiagnosticFiles = new Set<string>();
  for (const diagnostic of project.getProgram().getSyntacticDiagnostics()) {
    const raw: ts.Diagnostic = diagnostic.compilerObject;
    if (raw.file === undefined) continue;
    const file = files.relative(raw.file.fileName);
    if (file !== undefined) syntacticDiagnosticFiles.add(file);
  }
  return {
    compiler: ts,
    tree,
    declarationAt: (node) => typeof node === "object" && node !== null ? declarations.get(node) : undefined,
    relative: (compilerPath) => files.relative(compilerPath),
    pathOf: (source) => files.relative(source.fileName),
    sourceFor: (file) => sources.get(file) ?? byPath.get(path.resolve(files.root, file)),
    positionOf: (node) => {
      const source = node.getSourceFile();
      const file = files.relative(source.fileName) ?? source.fileName;
      const start = node.getStart(source);
      const end = node.getEnd();
      const startPosition = source.getLineAndCharacterOfPosition(start);
      const endPosition = source.getLineAndCharacterOfPosition(end);
      return {
        column: startPosition.character + 1, endColumn: endPosition.character + 1,
        endLine: endPosition.line + 1, end, file, line: startPosition.line + 1, start,
      };
    },
    syntacticDiagnostics: [...syntacticDiagnosticFiles].sort(),
  };
};

const declarationRootsOf = (files: SnapshotFileSystem, skip: readonly string[]): string[] =>
  files.listFiles()
    .filter((filePath) => isDeclarationFile(filePath) && files.text(filePath) !== undefined &&
      !isExcludedDirectory(path.posix.dirname(filePath), skip))
    .sort();

export const typescript = (options: TypeScriptProviderOptions): EngineProvider => {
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
  const configKey = configuredExtensions === undefined ? undefined : canonicalConfigKey({
    excludedDirectories: skip, excludePaths: excludedPaths, extensions: configuredExtensions,
    factsVersion: 6, flags, globs, mode: options.mode, name: "typescript-v2", tsconfig: options.tsconfig,
  });
  return {
    collect(originalFiles) {
      const files = sourcePathVisible(originalFiles, excludedPaths);
      const sourceModules = sourcesOf(files, globs, skip, excludedPaths);
      const supportRequests = supportSourceRequests(extensions, files);
      let tsconfig = options.tsconfig;
      if (tsconfig === undefined && review) {
        tsconfig = files.text("tsconfig.json") !== undefined
          ? "tsconfig.json"
          : files.text("jsconfig.json") !== undefined ? "jsconfig.json" : undefined;
      }
      if (tsconfig === undefined && !review) throw new Error("A tsconfig is required outside TypeScript review mode.");
      const configDiagnostics: string[] = [];
      const project = loadQueryProject(files, tsconfig, sourceModules, undefined, review, (diagnostics) => {
        configDiagnostics.push(...diagnostics);
      });
      const sourceFailures = registerQuerySources(files, project, supportRequests.map(({ file }) => file));
      if (review) {
        // Declaration files supply ambient types to the program; they never become graph modules (sourceModules excludes them).
        const declarationFailures = registerQuerySources(files, project, declarationRootsOf(files, skip));
        if (declarationFailures.length > 0) {
          throw new Error(`Captured declaration source unavailable (${declarationFailures[0]!.file}): ${declarationFailures[0]!.detail}`);
        }
      }
      const extensionFailures = supportRequests.flatMap((request) => sourceFailures
        .filter(({ file }) => file === request.file)
        .map(({ detail, file }) => ({ detail, extension: request.extension, file })));
      const context: QueryContext = contextFor(files, sourceModules, project, review, flags);
      const collectFull = () => {
        const treeCatalog = collectFactCatalog(context, [sourceTreeQuery]);
        const rawTree = treeCatalog.read(sourceTreeFactsKey)[0] as ReviewSourceTree | undefined;
        if (rawTree === undefined) throw new Error("TypeScript source-tree query did not produce its captured tree.");
        const diagnostics = review ? formattedDiagnostics(files, project, configDiagnostics) : [];
        const tree: ReviewSourceTree = rawTree.typescriptEvidence === undefined || diagnostics.length === 0
          ? rawTree
          : {
              ...rawTree,
              typescriptEvidence: {
                ...rawTree.typescriptEvidence,
                diagnostics: [...new Set([...rawTree.typescriptEvidence.diagnostics, ...diagnostics])],
              },
            };
        const extensionContext: QueryContext = extensions.length === 0 ? context : {
          ...context,
          typescript: typeScriptCollection(files, project, tree, declarationsOf(files, project, tree)),
        };
        const queries: FactQuery<unknown>[] = extensions.map(queryOf);
        if (queries.some(({ key }) => key.id === sourceTreeQuery.key.id)) throw new Error(`Duplicate fact query key: ${sourceTreeQuery.key.id}`);
        const extensionCatalog = collectFactCatalog(extensionContext, queries);
        const catalog: FactCatalog = {
          has: (key) => treeCatalog.has(key) || extensionCatalog.has(key),
          provenance: treeCatalog.provenance,
          ...(treeCatalog.uncapturedSources === undefined ? {} : { uncapturedSources: treeCatalog.uncapturedSources }),
          read: <TFact>(key: FactKey<TFact>): readonly TFact[] => key.id === sourceTreeQuery.key.id
            ? ([tree] as unknown as readonly TFact[])
            : (treeCatalog.has(key) ? treeCatalog.read(key) : extensionCatalog.read(key)),
        };
        const baseOutput = collectExtensions(extensions, catalog, normaliseSourceTree("typescript", tree), extensionFailures);
        return { tree, catalog, factKeys: [sourceTreeQuery.key, ...queries.map(({ key }) => key)], baseOutput };
      };
      const collectImports = () => {
        const tree = collectImportTree(context);
        return { tree, catalog: collectFactCatalog(context, []), factKeys: [], baseOutput: normaliseSourceTree("typescript", tree) };
      };
      const { tree, catalog, factKeys, baseOutput } = importsOnly ? collectImports() : collectFull();
      const tsconfigError = review && tsconfig !== undefined ? readCapturedConfig(files, tsconfig).error : undefined;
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
      for (const file of universe) {
        if (isDeclarationFile(file) && files.text(file) !== undefined) {
          missingImport(file, "Declaration files supply types only. Their imports were not collected.");
        }
      }
      for (const { filePath, absolutePath } of tree.modules) {
        const source = project.getSourceFileOrThrow(absolutePath).compilerNode;
        for (const ref of [...source.referencedFiles, ...source.typeReferenceDirectives, ...source.libReferenceDirectives]) {
          missingImport(filePath, `Triple-slash reference '${ref.fileName}' was not followed`, source.getLineAndCharacterOfPosition(ref.pos).line + 1);
        }
        for (const dep of source.amdDependencies) missingImport(filePath, `AMD dependency '${dep.path}' was not followed`);
      }
      return {
        catalog,
        factKeys,
        output: { ...baseOutput, limitFamilies, limits, universe },
      };
    },
    configKey,
    excludedDirectories: skip,
    fatalOnError: review,
    name: "typescript",
    sourceGlobs: globs,
    sources: (files) => universeOf(sourcePathVisible(files, excludedPaths), globs, skip, excludedPaths),
  };
};
