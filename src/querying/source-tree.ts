/** Purpose: Collect the canonical source tree and compose its semantic queries. */
import path from "node:path";

import { Node, type SourceFile } from "ts-morph";

import { collectClasses, collectExports, collectObjectMaps } from "./declarations";
import { collectModuleObservations } from "./module-observations";
import { collectReviewTree } from "./review-evidence";
import { sourceModuleAst } from "./source-module-ast";
import { canonicalPath } from "./source-resolution";
import { collectCallLiterals } from "./call-literals";
import { collectSymbolRelations } from "./symbol-relations";

import {
  type FactQuery,
  type QueryContext,
  type ReviewSourceTree,
  type SourceDirectoryFact,
  type SourceModuleAst,
  type SourceModuleFact,
  type SourceModuleInput,
  type SourceTreeFacts,
  type SymbolDeclarationRef,
  requireQueryProject,
} from "./index";

export type SourceModuleKind =
  | "config"
  | "enforcement"
  | "example"
  | "fixture"
  | "generated"
  | "production"
  | "story"
  | "support"
  | "test";

export const isRuntimeModule = (kind: SourceModuleKind): boolean =>
  kind === "generated" || kind === "production";

const layerOf = (
  absolutePath: string,
  layers: QueryContext["layers"],
): QueryContext["layers"][number] | undefined =>
  layers
    .filter(({ root }) => absolutePath === root || absolutePath.startsWith(`${root}${path.sep}`))
    .sort((left, right) => right.root.length - left.root.length)[0];

/** Builds the module fact every source-tree provider emits: the input plus its canonical path, owning layer and AST facts. */
export const sourceModuleFact = (
  context: QueryContext,
  input: SourceModuleInput,
  absolutePath: string,
  ast: SourceModuleAst,
  extras?: Pick<SourceModuleFact, "isCrateRoot" | "crateRootKind" | "allReachableViaCfgTest" | "submoduleTargets" | "modulePath">,
): SourceModuleFact => {
  const layer = layerOf(absolutePath, context.layers);
  return {
    ...input,
    ...extras,
    absolutePath,
    ast,
    layer: layer?.name,
    layerRoot: layer?.root,
    layerRootPath: layer === undefined
      ? undefined
      : path.relative(context.rootDirectory, layer.root).split(path.sep).join(path.posix.sep),
  };
};

const collectModules = <T extends SourceModuleInput>(
  context: QueryContext,
  collect: (input: SourceModuleInput, absolutePath: string, source: SourceFile) => T,
) => {
  const project = requireQueryProject(context);
  const sourceFiles = new Map<string, SourceFile>();
  const modules = context.sourceModules.map((input) => {
    const absolutePath = canonicalPath(context.files, path.join(context.rootDirectory, input.filePath));
    const sourceFile = project.getSourceFile(absolutePath);
    if (sourceFile === undefined) throw new Error(`Checked source is not loaded: ${input.filePath}`);
    sourceFiles.set(absolutePath, sourceFile);
    return collect(input, absolutePath, sourceFile);
  });
  return {
    modules: modules.sort((left, right) => left.filePath.localeCompare(right.filePath)),
    sourceFiles,
  };
};

/** The import graph needs registered sources but no declaration or export analysis. */
export const collectImportTree = (context: QueryContext) => {
  const { modules, sourceFiles } = collectModules(context, (input, absolutePath) => ({ ...input, absolutePath }));
  const { consumers, externalImports, inputErrors, unresolvedImports } = collectModuleObservations(context, modules, sourceFiles);
  return { modules, consumers, externalImports, inputErrors, unresolvedImports };
};

/** Derives the directory facts from module facts; shared by every source-tree provider. */
export const collectDirectories = (
  context: QueryContext,
  modules: readonly SourceModuleFact[],
): readonly SourceDirectoryFact[] => {
  const directModules = new Map<string, SourceModuleFact[]>();
  const childDirectories = new Map<string, Set<string>>();
  const directoryRoles = new Map<string, Set<SourceModuleFact["kind"]>>();
  for (const module of modules) {
    const directory = path.posix.dirname(module.filePath);
    directModules.set(directory, [...(directModules.get(directory) ?? []), module]);
    const sourceRoot = context.sourceRoots
      .filter((root) => root === "." || module.filePath === root || module.filePath.startsWith(`${root}/`))
      .sort((left, right) => right.length - left.length).at(0);
    if (sourceRoot === undefined) throw new Error(`Checked source has no source root: ${module.filePath}`);
    let child = directory;
    directoryRoles.set(directory, (directoryRoles.get(directory) ?? new Set()).add(module.kind));
    while (child !== sourceRoot) {
      const parent = path.posix.dirname(child);
      const children = childDirectories.get(parent) ?? new Set<string>();
      children.add(child);
      childDirectories.set(parent, children);
      directoryRoles.set(parent, (directoryRoles.get(parent) ?? new Set()).add(module.kind));
      child = parent;
    }
  }
  const directories = new Set([...directModules.keys(), ...childDirectories.keys()]);
  return [...directories].map((directoryPath) => {
    const modulesInDirectory = directModules.get(directoryPath) ?? [];
    const children = [...(childDirectories.get(directoryPath) ?? [])].sort();
    return {
      childDirectories: children,
      directChildren: [...children, ...modulesInDirectory.map(({ filePath }) => filePath)].sort(),
      directModules: modulesInDirectory,
      directoryPath,
      roles: [...(directoryRoles.get(directoryPath) ?? [])].sort(),
      runtimeChildDirectories: children.filter((child) =>
        [...(directoryRoles.get(child) ?? [])].some(isRuntimeModule),
      ),
      sourceRoot: context.sourceRoots.includes(directoryPath),
    };
  }).sort((left, right) => left.directoryPath.localeCompare(right.directoryPath));
};

type ReviewQueryContext = QueryContext & { readonly includeReviewEvidence?: boolean };

const wantsReviewEvidence = (context: ReviewQueryContext): boolean =>
  context.includeReviewEvidence ??
  (context.includeSymbolRelations === true &&
    context.includeEndPositions === true &&
    context.includeTypeImportEdges === true);

/** Collects canonical module, declaration, edge, and optional review facts from a query context. */
export const collectSourceTree = (context: QueryContext): ReviewSourceTree => {
  const relationOwners = context.includeSymbolRelations ? new Map<Node, SymbolDeclarationRef>() : undefined;
  const { modules, sourceFiles } = collectModules(context, (input, absolutePath, source) =>
    sourceModuleFact(context, input, absolutePath, sourceModuleAst(source, input.filePath, context, relationOwners)));
  const semantic = collectClasses(context, modules, sourceFiles);
  const reviewTree = wantsReviewEvidence(context) ? collectReviewTree(context, modules, sourceFiles) : undefined;
  const moduleFacts = reviewTree ?? collectModuleObservations(context, modules, sourceFiles);
  return {
    classes: semantic.classes,
    consumers: moduleFacts.consumers,
    declarations: modules.flatMap(({ ast }) => ast.declarations),
    directories: collectDirectories(context, modules),
    exports: collectExports(context, modules, sourceFiles),
    ...(moduleFacts.externalImports.length === 0 ? {} : { externalImports: moduleFacts.externalImports }),
    inheritance: semantic.inheritance,
    ...(moduleFacts.inputErrors.length === 0 ? {} : { inputErrors: moduleFacts.inputErrors }),
    modules,
    objectMaps: collectObjectMaps(context, modules, sourceFiles),
    ...(reviewTree !== undefined ? { typescriptEvidence: reviewTree.typescriptEvidence } : {}),
    ...(relationOwners !== undefined
      ? {
          symbolRelations: collectSymbolRelations(
            sourceFiles.values(),
            canonicalPath(context.files, context.rootDirectory),
            relationOwners,
            context.includeEndPositions,
          ),
          callLiterals: collectCallLiterals(
            sourceFiles.values(),
            canonicalPath(context.files, context.rootDirectory),
            relationOwners,
            context.includeEndPositions,
          ),
        }
      : {}),
    unresolvedImports: moduleFacts.unresolvedImports,
  };
};

export const sourceTreeQuery: FactQuery<SourceTreeFacts> = {
  collect: (context) => [collectSourceTree(context)],
  key: { id: "source-tree" },
};

export const publicModulePaths = (tree: SourceTreeFacts): Set<string> => {
  const exposed = new Set(
    tree.modules
      .filter(({ absolutePath, filePath, layerRoot }) =>
        layerRoot !== undefined &&
        path.dirname(absolutePath) === layerRoot &&
        /^index\.[cm]?[jt]sx?$/u.test(path.posix.basename(filePath)),
      )
      .map(({ filePath }) => filePath),
  );
  for (let changed = true; changed;) {
    changed = false;
    for (const edge of tree.consumers) {
      if (edge.kind !== "re-export" || edge.outOfScope || !exposed.has(edge.consumer) || exposed.has(edge.target)) continue;
      exposed.add(edge.target);
      changed = true;
    }
  }
  return exposed;
};

export const consumersOf = (tree: SourceTreeFacts, target: string): string[] => [
  ...new Set(tree.consumers.filter((edge) => edge.target === target).map(({ consumer }) => consumer)),
];
