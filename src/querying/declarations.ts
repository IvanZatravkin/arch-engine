/** Purpose: Collect declarations, compiler-resolved class edges, exports, and object maps. */
import { Node as MorphNode, type ClassDeclaration, type ClassExpression, type ExpressionWithTypeArguments, type Node as MorphNodeType, type ObjectLiteralExpression, type SourceFile, type Type, SyntaxKind } from "ts-morph";

import { collectExports as collectModuleExports } from "./export-evidence";
import { declarationKind, declarationName, locationOf, qualifiedNameOf } from "./source-module-ast";
import { canonicalPath } from "./source-resolution";

import type {
  ClassFact,
  DeclarationRef,
  ExportFact,
  InheritanceFact,
  ObjectMapEntryFact,
  ObjectMapFact,
  QueryContext,
  SourceModuleFact,
} from "./index";

const declarationRefs = (context: QueryContext, modules: readonly SourceModuleFact[]) => {
  const byAbsolutePath = new Map(modules.map((module) => [module.absolutePath, module]));
  return (node: unknown): DeclarationRef | undefined => {
    if (!MorphNode.isNode(node)) return undefined;
    const module = byAbsolutePath.get(canonicalPath(context.files, node.getSourceFile().getFilePath()));
    if (module === undefined) return undefined;
    if (!context.includeNestedDeclarations && (MorphNode.isClassExpression(node) || MorphNode.isFunctionExpression(node))) {
      return { filePath: module.filePath, kind: undefined, name: "default" };
    }
    const kind = declarationKind(node);
    const qualifiedName = context.includeNestedDeclarations && (kind === "class" || kind === "function")
      ? qualifiedNameOf(node) : undefined;
    return {
      filePath: module.filePath, kind, name: declarationName(node) ?? "default",
      ...(qualifiedName === undefined ? {} : { qualifiedName }),
    };
  };
};

const declarationsForType = (type: Type): readonly unknown[] => {
  const symbol = type.getSymbol();
  const aliased = symbol?.getAliasedSymbol();
  return aliased?.getDeclarations() ?? symbol?.getDeclarations() ?? [];
};

const safeBaseTypes = (declaration: ClassDeclaration | ClassExpression): readonly Type[] => {
  try {
    return declaration.getBaseTypes();
  } catch {
    // External JavaScript heritage may have no compiler type; retain its unresolved fact.
    return [];
  }
};

const heritageFact = (
  kind: InheritanceFact["kind"],
  clause: ExpressionWithTypeArguments,
  derived: DeclarationRef,
  declarations: readonly unknown[],
  refForNode: ReturnType<typeof declarationRefs>,
): InheritanceFact => {
  const base = declarations.map(refForNode).find((ref) => ref !== undefined);
  const { column, line } = locationOf(clause);
  return {
    ...(kind === undefined ? {} : { kind }),
    base, baseText: clause.getText(), column, derived, line, resolved: base !== undefined,
  };
};

const collectClasses = (
  context: QueryContext,
  modules: readonly SourceModuleFact[],
  sourceFiles: ReadonlyMap<string, SourceFile>,
): { readonly classes: readonly ClassFact[]; readonly inheritance: readonly InheritanceFact[] } => {
  const refForNode = declarationRefs(context, modules);
  const classes: ClassFact[] = [];
  const inheritance: InheritanceFact[] = [];
  for (const module of modules) {
    const sourceFile = sourceFiles.get(module.absolutePath);
    if (sourceFile === undefined) throw new Error(`Checked source is not loaded: ${module.filePath}`);
    const exported = new Set(
      module.ast.exportedDeclarations
        .filter(({ kind }) => kind === "class")
        .map(({ name, qualifiedName }) => qualifiedName ?? name),
    );
    const declarations = !context.includeNestedDeclarations ? sourceFile.getClasses() : [
      ...sourceFile.getDescendantsOfKind(SyntaxKind.ClassDeclaration),
      ...sourceFile.getDescendantsOfKind(SyntaxKind.ClassExpression),
    ].sort((left, right) => left.getStart() - right.getStart());
    for (const declaration of declarations) {
      const name = declaration.getName() ?? "default";
      const qualifiedName = context.includeNestedDeclarations ? qualifiedNameOf(declaration) : undefined;
      const { line, column } = locationOf(declaration);
      classes.push({
        abstract: declaration.isAbstract(),
        column,
        exported: exported.has(qualifiedName ?? name),
        filePath: module.filePath,
        line,
        name,
        ...(qualifiedName === undefined ? {} : { qualifiedName }),
      });
      const derived = { filePath: module.filePath, kind: "class" as const, name,
        ...(qualifiedName === undefined ? {} : { qualifiedName }) };
      const extendsClause = declaration.getExtends();
      if (extendsClause !== undefined) {
        inheritance.push(heritageFact(
          context.includeHeritageKinds ? "extends" : undefined, extendsClause, derived,
          safeBaseTypes(declaration).flatMap(declarationsForType), refForNode,
        ));
      }
      if (!context.includeHeritageKinds) continue;
      for (const clause of declaration.getImplements()) {
        const symbol = compilerOwns(clause) ? clause.getExpression().getSymbol() : undefined;
        const targets = symbol?.getAliasedSymbol()?.getDeclarations() ?? symbol?.getDeclarations() ?? [];
        inheritance.push(heritageFact("implements", clause, derived, targets, refForNode));
      }
    }
  }
  return { classes, inheritance };
};

const collectExports = (
  context: QueryContext,
  modules: readonly SourceModuleFact[],
  sourceFiles: ReadonlyMap<string, SourceFile>,
): readonly ExportFact[] => collectModuleExports(modules, sourceFiles, declarationRefs(context, modules));

const targetRef = (node: unknown, refForNode: ReturnType<typeof declarationRefs>): DeclarationRef | undefined => {
  if (!MorphNode.isNode(node)) return undefined;
  try {
    const symbol = MorphNode.isShorthandPropertyAssignment(node) ? node.getValueSymbol() : node.getSymbol();
    const declarations = symbol?.getAliasedSymbol()?.getDeclarations() ?? symbol?.getDeclarations() ?? [];
    return declarations.map(refForNode).find((ref) => ref !== undefined);
  } catch {
    // Like external heritage, a selected JS expression may have no compiler symbol.
    return undefined;
  }
};

const compilerOwns = (node: MorphNodeType): boolean => {
  const source = node.getSourceFile();
  return source.getProject().getProgram().compilerObject.getSourceFile(source.getFilePath()) !== undefined;
};

const objectLiteral = (node: MorphNodeType | undefined): MorphNodeType | undefined => {
  if (node === undefined) return undefined;
  if (MorphNode.isAsExpression(node) || MorphNode.isSatisfiesExpression(node) || MorphNode.isParenthesizedExpression(node)) {
    return objectLiteral(node.getExpression());
  }
  if (MorphNode.isCallExpression(node) && node.getExpression().getText() === "Object.freeze" &&
    compilerOwns(node) &&
    node.getArguments().length === 1 && node.getExpression().getSymbol()?.getDeclarations().every(
      (declaration) => declaration.getProject().getProgram().compilerObject.isSourceFileDefaultLibrary(declaration.getSourceFile().compilerNode),
    )) return objectLiteral(node.getArguments()[0]);
  return node;
};

const literalValue = (node: MorphNodeType | undefined) => {
  if (node === undefined) return undefined;
  if (MorphNode.isStringLiteral(node) || MorphNode.isNumericLiteral(node) || MorphNode.isNoSubstitutionTemplateLiteral(node)) {
    return node.getLiteralValue();
  }
  // Individually selected JS can be parsed while allowJs excludes it from the compiler program.
  // Its syntax remains observable, but asking the type checker about it can crash inside TypeScript.
  if (!compilerOwns(node)) return undefined;
  return node.getType().getLiteralValue();
};

const objectMapEntries = (initializer: ObjectLiteralExpression, refForNode: ReturnType<typeof declarationRefs>): ObjectMapEntryFact[] => {
  return initializer.getProperties().flatMap((property) => {
    if (MorphNode.isPropertyAssignment(property) || MorphNode.isShorthandPropertyAssignment(property)) {
      const shorthand = MorphNode.isShorthandPropertyAssignment(property);
      const valueNode = shorthand ? property.getNameNode() : property.getInitializer();
      const target = targetRef(shorthand ? property : valueNode, refForNode);
      const location = locationOf(property);
      const name = property.getNameNode();
      const computed = MorphNode.isComputedPropertyName(name);
      const key = computed ? literalValue(name.getExpression())
        : MorphNode.isStringLiteral(name) || MorphNode.isNumericLiteral(name) ? name.getLiteralValue() : property.getName();
      if ((typeof key !== "string" && typeof key !== "number") || (!shorthand && !computed && key === "__proto__")) {
        return [{ ...location, key: property.getName(), target: undefined }];
      }
      const value = literalValue(valueNode);
      return [{ column: location.column, key: String(key), line: location.line, target,
        ...(typeof value === "string" || typeof value === "number" ? { value } : {}),
      }];
    }
    return [{ ...locationOf(property), key: property.getText(), target: undefined }];
  });
};

const collectObjectMaps = (
  context: QueryContext,
  modules: readonly SourceModuleFact[],
  sourceFiles: ReadonlyMap<string, SourceFile>,
): readonly ObjectMapFact[] => {
  const refForNode = declarationRefs(context, modules);
  const objectMaps: ObjectMapFact[] = [];
  for (const module of modules) {
    const sourceFile = sourceFiles.get(module.absolutePath);
    if (sourceFile === undefined) throw new Error(`Checked source is not loaded: ${module.filePath}`);
    const exported = new Set(module.ast.exportedDeclarations.map(({ name }) => name));
    for (const variable of sourceFile.getVariableDeclarations()) {
      const name = variable.getName();
      if (variable.getVariableStatement()?.getSourceFile() !== sourceFile) continue;
      const initializer = objectLiteral(variable.getInitializer());
      if (initializer === undefined || !MorphNode.isObjectLiteralExpression(initializer)) continue;
      const entries = objectMapEntries(initializer, refForNode);
      objectMaps.push({ entries, exported: exported.has(name), filePath: module.filePath, name });
    }
  }
  return objectMaps;
};

export { collectClasses, collectExports, collectObjectMaps };
