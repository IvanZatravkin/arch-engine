/** Purpose: Compose canonical declaration, export, symbol, and module review evidence. */
import path from "node:path";

import { Node, SyntaxKind, ts, type CompilerOptions, type SourceFile } from "ts-morph";

import { printNode, semanticFingerprint } from "./content-evidence";
import { collectDeclarationAssociations, type DeclarationAssociations } from "./declaration-evidence";
import { collectModuleExportEvidence, type ExportSignature } from "./export-evidence";
import { collectModuleObservations, type ModuleObservationCollection } from "./module-observations";
import { declaredSignature, renderSignature, type RenderedSignature } from "./signature-evidence";
import { canonicalPath, declaredPackageNames, resolveModuleTarget } from "./source-resolution";
import { collectSymbolObservations } from "./symbol-observations";
import { projectPath } from "./symbols";
import { requireQueryProject, type QueryContext, type SourceModuleFact } from "./index";
import type { DeclarationEvidence, DeclRef, ModuleObservation, Span, SymbolObservation, TypeScriptEvidence } from "./typescript-evidence";

const refKey = ({ file, kind, qualifiedName, start }: DeclRef): string => `${file}\0${start}\0${kind}\0${qualifiedName}`;

const spanOf = (node: Node, file: string): Span => {
  const start = node.getStart();
  const end = node.getEnd();
  const source = node.getSourceFile().compilerNode;
  const startPos = source.getLineAndCharacterOfPosition(start);
  const endPos = source.getLineAndCharacterOfPosition(end);
  return {
    file, start, end,
    line: startPos.line + 1, column: startPos.character + 1,
    endLine: endPos.line + 1, endColumn: endPos.character + 1,
  };
};

const ownerOf = (node: Node, declarationAt: (node: unknown) => DeclRef | undefined): DeclRef | undefined => {
  for (const ancestor of node.getAncestors()) {
    const owner = declarationAt(ancestor);
    if (owner !== undefined) return owner;
  }
  return undefined;
};

// Type aliases and non-function variables are not owners of module sites: a require() inside
// `const x = require(...)` is a use by the enclosing file, not by `x`.
const moduleOwnerOf = (node: Node, declarationAt: (node: unknown) => DeclRef | undefined): DeclRef | undefined => {
  for (const ancestor of node.getAncestors()) {
    if (Node.isTypeAliasDeclaration(ancestor)) continue;
    if (Node.isVariableDeclaration(ancestor)) {
      const initializer = ancestor.getInitializer();
      if (initializer === undefined || !(Node.isArrowFunction(initializer) || Node.isFunctionExpression(initializer))) continue;
    }
    const owner = declarationAt(ancestor);
    if (owner !== undefined) return owner;
  }
  return undefined;
};

const unavailableType = (node: Node, file: string, detail: string): RenderedSignature => ({
  signature: `[Signature unavailable; declared source only] ${declaredSignature(node.compilerNode, file).signature}`,
  evidence: { basis: "compiler", detail, location: spanOf(node, file), status: "unavailable" },
});

const renderTypeSignature = (node: Node, checker: ts.TypeChecker, file: string): RenderedSignature => {
  const compilerNode = node.compilerNode;
  try {
    const text = checker.typeToString(checker.getTypeAtLocation(compilerNode), compilerNode, ts.TypeFormatFlags.NoTruncation).trim();
    if (text) return { signature: text, evidence: { basis: "compiler", location: spanOf(node, file), status: "available" } };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return unavailableType(node, file, `${error.name}: ${error.message}`);
  }
  return unavailableType(node, file, "Compiler returned no type signature.");
};

const renderNodeSignature = (node: Node, checker: ts.TypeChecker, file: string): RenderedSignature => {
  const compilerNode = node.compilerNode;
  if (ts.isFunctionLike(compilerNode)) return renderSignature(compilerNode, checker, file);
  if (Node.isVariableDeclaration(node) || Node.isPropertyDeclaration(node) || Node.isPropertySignature(node)) {
    const initializer = Node.isPropertySignature(node) ? undefined : node.getInitializer();
    if (initializer !== undefined && ts.isFunctionLike(initializer.compilerNode)) {
      return renderSignature(initializer.compilerNode, checker, file);
    }
    const typeNode = node.getTypeNode();
    return typeNode !== undefined ? declaredSignature(typeNode.compilerNode, file) : renderTypeSignature(node, checker, file);
  }
  return declaredSignature(compilerNode, file, checker);
};

const toExportSignature = ({ signature, evidence }: RenderedSignature): ExportSignature => ({
  signature: evidence.status === "unavailable" ? null : signature,
  signatureEvidence: evidence,
});

const unwrapAccessRoot = (node: Node): Node => {
  let current = node;
  while (Node.isPropertyAccessExpression(current) || Node.isElementAccessExpression(current)) current = current.getExpression();
  return current;
};

const importLiteralOf = (node: Node): Node | undefined => {
  const importDecl = node.getFirstAncestor(Node.isImportDeclaration);
  if (importDecl !== undefined) return importDecl.getModuleSpecifier();
  return node.getFirstAncestor(Node.isImportEqualsDeclaration)?.getModuleReference().asKind(SyntaxKind.ExternalModuleReference)?.getExpression();
};

const routeForNode = (
  operand: Node, target: Node | undefined, context: QueryContext,
  modulesByAbs: ReadonlyMap<string, SourceModuleFact>, declaredPackages: ReadonlySet<string>,
  root: string, compilerOptions: CompilerOptions,
): SymbolObservation["route"] | undefined => {
  if (target === undefined) return undefined;
  const targetAbs = canonicalPath(context.files, target.getSourceFile().getFilePath());
  const targetMod = modulesByAbs.get(targetAbs);
  if (targetMod === undefined) return undefined;
  if (targetAbs === canonicalPath(context.files, operand.getSourceFile().getFilePath())) {
    return { specifier: "", implementationFile: targetMod.filePath, via: "local" };
  }
  for (const decl of unwrapAccessRoot(operand).getSymbol()?.getDeclarations() ?? []) {
    const literal = importLiteralOf(decl);
    if (literal === undefined || (!Node.isStringLiteral(literal) && !Node.isNoSubstitutionTemplateLiteral(literal))) continue;
    const resolved = resolveModuleTarget({
      compilerOptions, declaredPackages, files: context.files,
      importer: decl.getSourceFile().compilerNode, rootDirectory: context.rootDirectory, specifier: literal.compilerNode,
    });
    const entryFile = typeof resolved === "string"
      ? (modulesByAbs.get(resolved)?.filePath ?? path.relative(root, resolved).split(path.sep).join("/"))
      : undefined;
    return {
      specifier: literal.getLiteralValue(),
      ...(entryFile === undefined ? {} : { entryFile }),
      implementationFile: targetMod.filePath,
      via: entryFile === undefined ? "unknown" : entryFile === targetMod.filePath ? "direct" : "reexport",
    };
  }
  return { specifier: "", implementationFile: targetMod.filePath, via: "unknown" };
};

const workerEntrySpecifier = (node: Node, modulesByAbs: ReadonlyMap<string, SourceModuleFact>, files: QueryContext["files"]): string | undefined => {
  if (!Node.isNewExpression(node)) return undefined;
  const expr = node.getExpression();
  if (!Node.isIdentifier(expr) || (expr.getText() !== "Worker" && expr.getText() !== "SharedWorker")) return undefined;
  const url = node.getArguments()[0];
  if (!Node.isNewExpression(url)) return undefined;
  const urlExpr = url.getExpression();
  if (!Node.isIdentifier(urlExpr) || urlExpr.getText() !== "URL" || url.getArguments().length !== 2) return undefined;
  const isCaptured = (identifier: Node) => (identifier.getSymbol()?.getDeclarations() ?? [])
    .some((decl) => modulesByAbs.has(canonicalPath(files, decl.getSourceFile().getFilePath())));
  if (isCaptured(expr) || isCaptured(urlExpr)) return undefined;
  const [specifier, base] = url.getArguments();
  if (specifier === undefined || base === undefined || (!Node.isStringLiteral(specifier) && !Node.isNoSubstitutionTemplateLiteral(specifier))) {
    return undefined;
  }
  if (!Node.isPropertyAccessExpression(base) || base.getName() !== "url") return undefined;
  const meta = base.getExpression();
  if (!Node.isMetaProperty(meta) || meta.getKeywordToken() !== SyntaxKind.ImportKeyword) return undefined;
  const text = specifier.getLiteralValue();
  return /^\.{1,2}\/[^\\?#]+$/u.test(text) ? text : undefined;
};

const collectDynamicBoundaries = (
  sourceFiles: Iterable<SourceFile>, modulesByAbs: ReadonlyMap<string, SourceModuleFact>,
  files: QueryContext["files"], declarationAt: (node: unknown) => DeclRef | undefined, root: string,
): TypeScriptEvidence["dynamicBoundaries"] => {
  const boundaries: TypeScriptEvidence["dynamicBoundaries"][number][] = [];
  const pattern = /(?:\.|^)(?:postMessage|addEventListener|emit|dispatch|subscribe|autorun|reaction|observe|Worker|SharedWorker)$/u;
  for (const source of sourceFiles) {
    const file = projectPath(source, root);
    for (const node of [...source.getDescendantsOfKind(SyntaxKind.CallExpression), ...source.getDescendantsOfKind(SyntaxKind.NewExpression)]) {
      const label = node.getExpression().getText();
      if (!pattern.test(label)) continue;
      const worker = label === "Worker" || label === "SharedWorker";
      const specifier = worker ? workerEntrySpecifier(node, modulesByAbs, files) : undefined;
      const owner = ownerOf(node, declarationAt);
      boundaries.push({
        span: spanOf(node, file), ...(owner === undefined ? {} : { owner }), label,
        ...(worker ? { workerEntry: specifier === undefined ? null : { specifier } } : {}),
      });
    }
  }
  return boundaries;
};

const buildReviewEvidence = (
  context: QueryContext, modules: readonly SourceModuleFact[], sourceFiles: ReadonlyMap<string, SourceFile>,
  moduleSites: readonly ModuleObservation[], shadowedRequires: ReadonlySet<string>, associations: DeclarationAssociations,
): TypeScriptEvidence => {
  const project = requireQueryProject(context);
  const checker = project.getTypeChecker().compilerObject;
  const compilerOptions = project.getCompilerOptions();
  const root = canonicalPath(context.files, context.rootDirectory);
  const modulesByAbs = new Map(modules.map((module) => [module.absolutePath, module]));
  let declaredPackages: ReadonlySet<string>;
  try {
    declaredPackages = declaredPackageNames(context.files);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    declaredPackages = new Set();
  }
  const nodeByRef = new Map<string, Node>();
  for (const source of sourceFiles.values()) {
    source.forEachDescendant((node) => {
      const ref = associations.declarationAt(node);
      if (ref !== undefined && !nodeByRef.has(refKey(ref))) nodeByRef.set(refKey(ref), node);
    });
  }
  const renderedByRef = new Map<string, RenderedSignature>();
  const declarations: DeclarationEvidence[] = associations.declarations.map((decl) => {
    const node = nodeByRef.get(refKey(decl.ref));
    const rendered = node === undefined
      ? { signature: "", evidence: { basis: "declared" as const, location: { file: decl.ref.file, line: 1, column: 1, endLine: 1, endColumn: 1, start: decl.ref.start, end: decl.ref.start }, status: "unavailable" as const, detail: "Declaration node unavailable." } }
      : renderNodeSignature(node, checker, decl.ref.file);
    renderedByRef.set(refKey(decl.ref), rendered);
    const text = node === undefined ? "" : printNode(node.compilerNode).trim();
    return {
      ref: decl.ref,
      location: node === undefined ? rendered.evidence.location : spanOf(node, decl.ref.file),
      ...(decl.owner === undefined ? {} : { owner: decl.owner }),
      ...(decl.component ? { component: true as const } : {}),
      ...(decl.callable ? { callable: true as const } : {}),
      ...(decl.typeOnly ? { typeOnly: true as const } : {}),
      signature: rendered.signature, signatureEvidence: [rendered.evidence], fingerprint: semanticFingerprint(text),
    };
  });
  const moduleEntries = modules.map((module) => {
    const source = sourceFiles.get(module.absolutePath);
    if (source === undefined) throw new Error(`Checked source is not loaded: ${module.filePath}`);
    const fullText = source.getFullText();
    const exports = collectModuleExportEvidence(source, associations.declarationAt, (target) => {
      const ref = associations.declarationAt(target);
      const cached = ref === undefined ? undefined : renderedByRef.get(refKey(ref));
      if (cached !== undefined) return toExportSignature(cached);
      return Node.isNode(target) ? toExportSignature(renderNodeSignature(target, checker, module.filePath)) : { signature: null };
    }).map(({ name, target, signature, signatureEvidence }) => ({
      name, ...(target === undefined ? {} : { target }), signature,
      ...(signatureEvidence === undefined ? {} : { signatureEvidence }),
    }));
    return {
      file: module.filePath,
      lines: source.compilerNode.getLineAndCharacterOfPosition(fullText.length).line + 1,
      semanticFingerprint: semanticFingerprint(fullText),
      exports,
    };
  });
  const moduleSiteKeys = new Set(moduleSites.map(({ span }) => `${span.file}\0${span.start}`));
  const rawSymbols = collectSymbolObservations(sourceFiles.values(), {
    rootDirectory: root, declarationFor: (node) => associations.declarationAt(node),
    print: (node) => printNode(node.compilerNode).trim(), fingerprint: (text) => semanticFingerprint(text),
    routeFor: (operand, target) => routeForNode(operand, target, context, modulesByAbs, declaredPackages, root, compilerOptions),
  });
  const symbolSites: SymbolObservation[] = rawSymbols.flatMap((site) => {
    if (site.kind !== "call" || site.operand !== "require") return [site];
    const key = `${site.span.file}\0${site.span.start}`;
    if (shadowedRequires.has(key)) return [{ ...site, requireIsShadowed: true } as SymbolObservation];
    return moduleSiteKeys.has(key) ? [] : [site];
  });
  const diagnostics = project.getProgram().getSyntacticDiagnostics().map(({ compilerObject: item }) => {
    const file = context.files.relative(item.file.fileName);
    const line = item.file.getLineAndCharacterOfPosition(item.start).line + 1;
    return `${file ?? "<project>"}:${line}: TS${item.code}: ${ts.flattenDiagnosticMessageText(item.messageText, " ")}`;
  });
  return {
    modules: moduleEntries, declarations, moduleSites, symbolSites,
    dynamicBoundaries: collectDynamicBoundaries(sourceFiles.values(), modulesByAbs, context.files, associations.declarationAt, root),
    diagnostics,
    ...(compilerOptions.baseUrl !== undefined ? { baseUrlCompatibility: "typescript-5.9" as const } : {}),
  };
};

/** Collect both legacy module facts and review evidence in one declaration/module pass. */
export const collectReviewTree = (
  context: QueryContext, modules: readonly SourceModuleFact[], sourceFiles: ReadonlyMap<string, SourceFile>,
): ModuleObservationCollection & { readonly typescriptEvidence: TypeScriptEvidence } => {
  const root = canonicalPath(context.files, context.rootDirectory);
  const associations = collectDeclarationAssociations(sourceFiles.values(), root);
  const moduleResult = collectModuleObservations(context, modules, sourceFiles, (node) => moduleOwnerOf(node, associations.declarationAt));
  return {
    ...moduleResult,
    typescriptEvidence: buildReviewEvidence(context, modules, sourceFiles, moduleResult.observations, moduleResult.shadowedRequires, associations),
  };
};

/** Assemble TypeScript review evidence from collected modules and optional pre-collected module sites. */
export const assembleReviewEvidence = (
  context: QueryContext, modules: readonly SourceModuleFact[], sourceFiles: ReadonlyMap<string, SourceFile>,
  moduleSites?: readonly ModuleObservation[], shadowedRequires?: ReadonlySet<string>,
): TypeScriptEvidence => {
  if (moduleSites === undefined) return collectReviewTree(context, modules, sourceFiles).typescriptEvidence;
  const associations = collectDeclarationAssociations(sourceFiles.values(), canonicalPath(context.files, context.rootDirectory));
  return buildReviewEvidence(context, modules, sourceFiles, moduleSites, shadowedRequires ?? new Set(), associations);
};
