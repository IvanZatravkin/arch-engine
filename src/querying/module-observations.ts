/** Purpose: Collect source-spanned module observations and legacy consumer/error facts. */
import { isBuiltin } from "node:module";
import path from "node:path";

import {
  Node,
  SyntaxKind,
  type CompilerOptions,
  type ExportDeclaration,
  type ImportDeclaration,
  type NoSubstitutionTemplateLiteral,
  type SourceFile,
  type StringLiteral,
} from "ts-morph";

import { printNode, semanticFingerprint } from "./content-evidence";
import { manifestParseError } from "./diagnostic";
import { requireIsShadowed } from "./require-binding";
import {
  ambiguousWorkspaceTarget,
  canonicalPath,
  declaredPackageNames,
  externalPackageName,
  isCapturedFile,
  missingPlainSpecifier,
  moduleResolutionHostWithOmissions,
  packageNameOf,
  resolutionFailure,
  resolveModuleTarget,
} from "./source-resolution";
import {
  requireQueryProject,
  type ConsumerEdgeFact,
  type QueryContext,
  type SourceModuleFact,
  type SourceTreeFacts,
  type UnresolvedImportFact,
} from "./index";
import type { DeclRef, ModuleObservation, ModuleTarget } from "./typescript-evidence";
import { workspaceMembership } from "./workspace-membership";

export interface ModuleObservationCollection {
  readonly observations: readonly ModuleObservation[];
  readonly consumers: readonly ConsumerEdgeFact[];
  readonly externalImports: NonNullable<SourceTreeFacts["externalImports"]>;
  readonly inputErrors: NonNullable<SourceTreeFacts["inputErrors"]>;
  readonly unresolvedImports: readonly UnresolvedImportFact[];
  readonly shadowedRequires: ReadonlySet<string>;
}

const importIsTypeOnly = (declaration: ImportDeclaration): boolean =>
  declaration.isTypeOnly() ||
  (declaration.getDefaultImport() === undefined &&
    declaration.getNamespaceImport() === undefined &&
    declaration.getNamedImports().length > 0 &&
    declaration.getNamedImports().every((item) => item.isTypeOnly()));

const exportIsTypeOnly = (declaration: ExportDeclaration): boolean =>
  declaration.isTypeOnly() ||
  (declaration.getNamedExports().length > 0 && declaration.getNamedExports().every((item) => item.isTypeOnly()));

const moduleLiteral = (node: Node | undefined): StringLiteral | NoSubstitutionTemplateLiteral | undefined =>
  Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node) ? node : undefined;

const toPosixRelative = (root: string, target: string): string =>
  path.relative(root, target).split(path.sep).join("/");

const pathMappingMatch = (specifier: string, pattern: string): string | undefined => {
  const wildcard = pattern.indexOf("*");
  if (wildcard < 0) return pattern === specifier ? "" : undefined;
  const prefix = pattern.slice(0, wildcard);
  const suffix = pattern.slice(wildcard + 1);
  return specifier.startsWith(prefix) && specifier.endsWith(suffix) && specifier.length >= prefix.length + suffix.length
    ? specifier.slice(prefix.length, specifier.length - suffix.length)
    : undefined;
};

const localMissingTarget = (
  specifier: string,
  absoluteImporter: string,
  compilerOptions: CompilerOptions,
  root: string,
  files: QueryContext["files"],
): ModuleTarget => {
  let inventory: ReadonlySet<string> | undefined;
  const captured = (candidate: string): boolean => {
    inventory ??= new Set([...files.listFiles(), ...files.provenance.limits.map(({ path: filePath }) => filePath)]);
    return isCapturedFile(inventory, candidate);
  };
  const plain = missingPlainSpecifier(specifier, path.dirname(absoluteImporter), root, captured);
  const matched = Object.entries(compilerOptions.paths ?? {})
    .filter(([pattern]) => pathMappingMatch(plain, pattern) !== undefined)
    .sort(([a], [b]) => Number(b === plain) - Number(a === plain) || b.indexOf("*") - a.indexOf("*"));
  if (matched.length > 0) {
    const [pattern, targets] = matched[0]!;
    const match = pathMappingMatch(plain, pattern)!;
    const base = path.resolve(root, typeof compilerOptions.pathsBasePath === "string"
      ? compilerOptions.pathsBasePath
      : compilerOptions.baseUrl ?? root);
    return {
      state: "local-missing",
      candidates: targets.map((target) => toPosixRelative(root, path.resolve(base, target.replace("*", match)))),
      reason: `tsconfig paths: ${pattern}`,
    };
  }
  if (plain.startsWith(".") || plain.startsWith("/")) {
    const target = plain.startsWith("/") ? path.resolve(root, plain.slice(1)) : path.resolve(path.dirname(absoluteImporter), plain);
    return { state: "local-missing", candidates: [toPosixRelative(root, target)], reason: "relative/absolute project import" };
  }
  if (plain.startsWith("#")) {
    return { state: "local-missing", candidates: [], reason: "package-private import requires captured package imports mapping" };
  }
  if (typeof compilerOptions.baseUrl === "string") {
    const candidate = toPosixRelative(root, path.resolve(root, compilerOptions.baseUrl, plain));
    if (captured(candidate)) {
      return { state: "local-missing", candidates: [candidate], reason: "baseUrl target present in inventory but unavailable to compiler" };
    }
  }
  return { state: "local-missing", candidates: [], reason: "module target did not resolve" };
};

const moduleSpecifiers = (
  source: SourceFile,
  filePath: string,
  { collectCommonJs = true, includeTypeImportEdges = false }: QueryContext,
  shadowedRequires: Set<string>,
) => {
  const site = (node: Node, kind: ConsumerEdgeFact["kind"], specifier: Node | undefined, typeOnly = false) => ({
    node, kind, specifier, typeOnly,
    line: node.getStartLineNumber(),
    column: node.getStart() - node.getStartLinePos() + 1,
  });
  // Keep the catalog's syntax-category order while walking the tree just once.
  type Site = ReturnType<typeof site>;
  const imports: Site[] = [], exports: Site[] = [], dynamic: Site[] = [];
  const requires: Site[] = [], equals: Site[] = [], typeImports: Site[] = [];
  source.forEachDescendant((node) => {
    if (Node.isImportDeclaration(node)) {
      imports.push(site(node, "import", node.getModuleSpecifier(), importIsTypeOnly(node)));
    } else if (Node.isExportDeclaration(node)) {
      const specifier = node.getModuleSpecifier();
      if (specifier) exports.push(site(node, "re-export", specifier, exportIsTypeOnly(node)));
    } else if (Node.isCallExpression(node)) {
      const expression = node.getExpression();
      if (expression.getKind() === SyntaxKind.ImportKeyword) {
        dynamic.push(site(node, "dynamic-import", node.getArguments()[0]));
      } else if (collectCommonJs && Node.isIdentifier(expression) && expression.getText() === "require") {
        if (requireIsShadowed(expression)) shadowedRequires.add(`${filePath}\0${node.getStart()}`);
        else requires.push(site(node, "require", node.getArguments()[0]));
      }
    } else if (collectCommonJs && Node.isImportEqualsDeclaration(node)) {
      const literal = moduleLiteral(node.getModuleReference().asKind(SyntaxKind.ExternalModuleReference)?.getExpression());
      if (literal) equals.push(site(node, "require", literal, node.isTypeOnly()));
    } else if (includeTypeImportEdges && Node.isImportTypeNode(node)) {
      const argument = node.getArgument();
      typeImports.push(site(node, "type-import", Node.isLiteralTypeNode(argument) ? argument.getLiteral() : argument, true));
    }
  });
  return [...imports, ...exports, ...dynamic, ...requires, ...equals, ...typeImports];
};

/** Syntax categories are collected separately; observations are reported in the order they appear in source. */
const sortFromIndex = (list: ModuleObservation[], from: number): void => {
  const tail = list.splice(from).sort((a, b) => a.span.start - b.span.start);
  for (const item of tail) list.push(item);
};

const observationKind = (kind: ConsumerEdgeFact["kind"], typeOnly: boolean): ModuleObservation["kind"] =>
  kind === "type-import" || typeOnly ? "type-import" : kind === "re-export" ? "reexport" : "import";

export const collectModuleObservations = (
  context: QueryContext,
  modules: readonly Pick<SourceModuleFact, "absolutePath" | "filePath">[],
  sourceFiles: ReadonlyMap<string, SourceFile>,
  ownerAt?: (node: Node) => DeclRef | undefined,
): ModuleObservationCollection => {
  const root = canonicalPath(context.files, context.rootDirectory);
  const byPath = new Map(modules.map((module) => [module.absolutePath, module]));
  const compilerOptions = requireQueryProject(context).getCompilerOptions();
  const inputErrors: { detail: string; filePath: string }[] = [];
  let declaredPackages: ReadonlySet<string>;
  try {
    declaredPackages = declaredPackageNames(context.files);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    if (context.strict) throw manifestParseError("package.json", error.message);
    declaredPackages = new Set();
    inputErrors.push({ detail: error.message, filePath: "package.json" });
  }
  const membership = workspaceMembership(context.files);
  const host = moduleResolutionHostWithOmissions(context.files, context.rootDirectory);
  const omittedPaths = new Set(context.files.provenance.limits.map(({ path: file }) =>
    canonicalPath(context.files, path.join(context.rootDirectory, file))));
  for (const { detail, filePath } of membership.inputErrors) {
    if (!inputErrors.some((entry) => entry.filePath === filePath && entry.detail === detail)) {
      inputErrors.push({ detail, filePath });
    }
  }
  const observations: ModuleObservation[] = [];
  const consumers: ConsumerEdgeFact[] = [];
  const externalImports: NonNullable<SourceTreeFacts["externalImports"]>[number][] = [];
  const unresolvedImports: UnresolvedImportFact[] = [];
  const shadowedRequires = new Set<string>();

  for (const consumer of modules) {
    const source = sourceFiles.get(consumer.absolutePath);
    if (source === undefined) throw new Error(`Checked source is not loaded: ${consumer.filePath}`);
    const firstObservation = observations.length;
    for (const site of moduleSpecifiers(source, consumer.filePath, context, shadowedRequires)) {
      const literal = moduleLiteral(site.specifier);
      const literalText = literal?.getLiteralValue();
      const specifier = literalText ?? site.specifier?.getText();
      const resolved = resolveModuleTarget({
        compilerOptions, declaredPackages, files: context.files,
        importer: source.compilerNode, membership, rootDirectory: context.rootDirectory, specifier: literal?.compilerNode,
      }, host);
      const dependency = typeof resolved === "string" ? byPath.get(resolved) : undefined;
      const targetPath = typeof resolved === "string" ? toPosixRelative(root, resolved) : undefined;
      const omitted = dependency === undefined && typeof resolved === "string" && omittedPaths.has(resolved);
      const external = typeof resolved === "string" && targetPath !== undefined &&
        (targetPath === ".." || targetPath.startsWith("../") || path.isAbsolute(targetPath) ||
          targetPath.split("/").includes("node_modules"));
      let target: ModuleTarget;
      if (dependency !== undefined) {
        target = { state: "internal", file: dependency.filePath };
      } else if (omitted && typeof resolved === "string" && /\.[cm]?[jt]sx?$/iu.test(resolved)) {
        target = { state: "uncaptured", ...(targetPath === undefined ? {} : { file: targetPath }) };
      } else if (typeof resolved === "string" && targetPath !== undefined) {
        target = { state: external ? "external" : "internal", file: targetPath };
      } else if (resolved === null) {
        target = literal === undefined || specifier === undefined
          ? { state: "dynamic", reason: "non-literal module specifier" }
          : ambiguousWorkspaceTarget(specifier, membership.ambiguous) ??
            localMissingTarget(specifier, source.getFilePath(), compilerOptions, root, context.files);
      } else if (specifier !== undefined && (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("#"))) {
        target = localMissingTarget(specifier, source.getFilePath(), compilerOptions, root, context.files);
      } else if (specifier !== undefined && (isBuiltin(specifier) || declaredPackages.has(packageNameOf(specifier)))) {
        target = { state: "external", reason: isBuiltin(specifier) ? "Node built-in" : "declared package" };
      } else {
        target = { state: "unclassified", reason: "bare module has no captured resolution or declaration" };
      }
      const endPos = source.compilerNode.getLineAndCharacterOfPosition(site.node.getEnd());
      const end = context.includeEndPositions ? { endLine: endPos.line + 1, endColumn: endPos.character + 1 } : {};
      const text = printNode(site.node.compilerNode).trim();
      const owner = ownerAt?.(site.node);
      observations.push({
        kind: observationKind(site.kind, site.typeOnly),
        span: {
          file: consumer.filePath, line: site.line, column: site.column,
          endLine: endPos.line + 1, endColumn: endPos.character + 1,
          start: site.node.getStart(), end: site.node.getEnd(),
        },
        ...(owner === undefined ? {} : { owner }),
        ...(specifier === undefined ? {} : { specifier }),
        text, fingerprint: semanticFingerprint(text), target,
      });
      if (resolved === null) {
        if (context.strict) return resolutionFailure(consumer.filePath, literalText);
        unresolvedImports.push({ filePath: consumer.filePath, kind: site.kind, line: site.line, specifier: specifier ?? "" });
        continue;
      }
      const packageName = literalText === undefined ? undefined : externalPackageName(literalText, resolved, root);
      if (packageName !== undefined && literal !== undefined) {
        const unresolved = !isBuiltin(literal.getLiteralValue()) &&
          (!declaredPackages.has(packageName) || (resolved === undefined && context.files.provenance.dependencyTypes === "installed"));
        externalImports.push({
          ...(unresolved ? { unresolved: true as const } : {}),
          consumer: consumer.filePath, kind: site.kind, line: site.line, column: site.column,
          packageName, specifier: literal.getLiteralValue(), typeOnly: site.typeOnly, ...end,
        });
        continue;
      }
      if (typeof resolved !== "string" || literal === undefined) continue;
      if (dependency === undefined && omitted) {
        const targetFile = context.files.relative(resolved);
        if (targetFile !== undefined) {
          unresolvedImports.push({
            filePath: consumer.filePath, kind: site.kind, line: site.line,
            specifier: literal.getLiteralValue(), targetFile, typeOnly: site.typeOnly,
          });
        }
        continue;
      }
      if (dependency === undefined && !context.includeOutOfScopeEdges && !context.includeResourceEdges) continue;
      const targetFile = dependency?.filePath ?? targetPath!;
      const resource = !/\.[cm]?[jt]sx?$/iu.test(targetFile);
      if (dependency === undefined && (!(resource ? context.includeResourceEdges : context.includeOutOfScopeEdges) ||
        external || !context.files.fileExists(resolved))) continue;
      consumers.push({
        consumer: consumer.filePath, kind: resource && context.includeResourceEdges ? "resource" : site.kind,
        target: targetFile, specifier: literal.getLiteralValue(), typeOnly: site.typeOnly,
        line: site.line, column: site.column, ...end, ...(dependency === undefined ? { outOfScope: true as const } : {}),
      });
    }
    sortFromIndex(observations, firstObservation);
  }
  return { observations, consumers, externalImports, inputErrors, unresolvedImports, shadowedRequires };
};
