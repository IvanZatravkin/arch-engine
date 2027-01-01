/** Purpose: Project ordinary TypeScript facts without collecting review sites or rendering signatures. */
import * as ast from "typescript7/ast";
import type { Node, SourceFile } from "typescript7/ast";

import type { QueryContext } from "./index";
import type {
  ClassFact, DeclarationRef, ExportFact, InheritanceFact, SourceModuleFact, SymbolDeclarationRef,
} from "./source-tree-facts";
import { collectIndex, topLevel } from "./ts7-evidence/declarations";
import { exportsOf, type Entry } from "./ts7-evidence/exports";
import { createSiteResolution, dynamicCalls, resolvedTarget, toDeclarationRef } from "./ts7-evidence/origins";
import { querySites } from "./ts7-evidence/semantics";
import { planSites } from "./ts7-evidence/sites";
import {
  declarationKind, declarationName, locationOf, qualifiedNameOf, sourceModuleAst, topDeclarations,
} from "./ts7-ordinary-ast";
import { bindSessionDeclarations, type QuerySession } from "./ts7-session";
import { objectMapNodes, objectMapsOf } from "./ts7-session-expressions";
import { isChecked, selectedSource } from "./ts7-session-syntax";

type Reference = (node: Node) => DeclarationRef | undefined;

interface Heritage {
  readonly kind: "extends" | "implements";
  readonly derived: DeclarationRef;
  readonly element: ast.HeritageClauseElement;
}

// A selected JS file outside the program can show its own explicit export syntax.
// Its identifiers cannot be used as evidence of a resolved import.
function syntaxExports(nodes: Node[], entries: Entry[]) {
  for (const declaration of nodes) {
    const statement = ast.isVariableDeclaration(declaration) ? declaration.parent.parent : declaration;
    const modifiers = statement.getModifiers();
    if (!modifiers?.some(({ kind }) => kind === ast.SyntaxKind.ExportKeyword)) continue;
    if (ast.isVariableDeclaration(declaration) && !ast.isIdentifier(declaration.name)) {
      const visit = (pattern: ast.BindingName): void => {
        if (ast.isIdentifier(pattern)) entries.push({ name: pattern.text, node: pattern, typeOnly: false });
        else for (const element of pattern.elements) if (element.name) visit(element.name);
      };
      visit(declaration.name);
      continue;
    }
    const name = modifiers.some(({ kind }) => kind === ast.SyntaxKind.DefaultKeyword)
      ? "default" : declarationName(declaration);
    if (name) entries.push({ name, declaration, node: declaration, typeOnly: false });
  }
}

function addExports(
  source: SourceFile, file: string, entries: Entry[], reference: Reference,
  exported: Map<Node, Set<string>>, exports: ExportFact[],
) {
  // The ordinary format follows the functions-first binder order. Use the export site
  // so aliases of functions retain their position, and keep merged symbols together.
  const hoisted = new Set<string>();
  for (const { name, node } of entries) {
    if (ast.isFunctionDeclaration(node) && node.parent === source) hoisted.add(name);
  }
  if (hoisted.size) entries.sort((a, b) => Number(hoisted.has(b.name)) - Number(hoisted.has(a.name)));
  const seen = new Set<string>();
  for (const { name: exportedName, declaration, node, typeOnly } of entries) {
    if (declaration?.getSourceFile() === source) {
      exported.set(declaration, (exported.get(declaration) ?? new Set()).add(exportedName));
    }
    const target = declaration && reference(declaration);
    const key = JSON.stringify([exportedName, target?.filePath, target?.name]);
    if (seen.has(key)) continue;
    seen.add(key);
    const { column, line } = locationOf(declaration ?? node);
    exports.push({
      column, exportedName, kind: target?.filePath === file ? "local" : "re-export",
      line, sourceFile: file, target, typeOnly,
    });
  }
}

export function collectOrdinaryTree(context: QueryContext, session: QuerySession, inputs: readonly SourceModuleFact[]) {
  const sourceFiles = new Map<string, SourceFile>();
  const paths = new Map<SourceFile, string>();
  const declarations = new Map<SourceFile, Node[]>();
  const checked: string[] = [];
  const nested = (node: Node) => {
    if ((ast.isClassLikeDeclaration(node) || ast.isFunctionDeclaration(node) ||
      ast.isFunctionExpression(node)) && !topLevel(node)) declarations.get(node.getSourceFile())!.push(node);
  };
  for (const { absolutePath, filePath } of inputs) {
    const source = selectedSource(session, filePath);
    sourceFiles.set(absolutePath, source);
    paths.set(source, filePath);
    declarations.set(source, topDeclarations(source));
    if (isChecked(session, source)) checked.push(filePath);
    else if (context.includeNestedDeclarations) {
      const visit = (node: Node): void => { nested(node); node.forEachChild(visit); };
      source.forEachChild(visit);
    }
  }
  const index = collectIndex(session, checked);
  bindSessionDeclarations(session, index.declarationAt);
  if (context.includeNestedDeclarations) index.nodes.forEach(nested);
  const variables = [...declarations.values()].flat().filter(ast.isVariableDeclaration);
  const { entryNodes, freezeCalls } = objectMapNodes(variables);
  const sites = planSites(index.nodes).filter((site) =>
    site.kind === "heritage" || entryNodes.has(site.node) || freezeCalls.has(site.node));
  const answers = querySites(session, index, sites);
  const resolution = createSiteResolution(index, sites, answers, dynamicCalls(session, sites));
  const indexedReference: Reference = (node) => {
    const ref = index.declarationAt(node);
    return ref && toDeclarationRef(ref);
  };
  const reference: Reference = (node) => {
    const filePath = paths.get(node.getSourceFile());
    if (!filePath || ast.isBindingElement(node)) return undefined;
    if (!context.includeNestedDeclarations && (ast.isClassExpression(node) || ast.isFunctionExpression(node))) {
      return { filePath, kind: undefined, name: "default" };
    }
    const kind = declarationKind(node);
    const qualifiedName = context.includeNestedDeclarations && (kind === "class" || kind === "function")
      ? qualifiedNameOf(node) : undefined;
    return { filePath, kind, name: declarationName(node) ?? "default",
      ...(qualifiedName === undefined ? {} : { qualifiedName }) };
  };
  const relationOwners = context.includeSymbolRelations ? new Map<Node, SymbolDeclarationRef>() : undefined;
  const exported = new Map<Node, Set<string>>();
  const exports: ExportFact[] = [];
  const classes: ClassFact[] = [];
  const clauses: Heritage[] = [];
  const modules = inputs.map((input) => {
    const source = sourceFiles.get(input.absolutePath)!;
    const nodes = declarations.get(source)!;
    const entries = exportsOf(session, source, answers);
    if (!isChecked(session, source)) syntaxExports(nodes.filter(topLevel), entries);
    addExports(source, input.filePath, entries, reference, exported, exports);
    const ordered = nodes.filter(ast.isClassLikeDeclaration).sort((a, b) => a.getStart() - b.getStart());
    for (const owner of ordered) {
      const derived = reference(owner)!;
      const { name, qualifiedName } = derived;
      const { column, line } = locationOf(owner);
      classes.push({
        abstract: owner.getModifiers()?.some(({ kind }) => kind === ast.SyntaxKind.AbstractKeyword) ?? false,
        column, exported: exported.has(owner), filePath: input.filePath, line, name,
        ...(qualifiedName === undefined ? {} : { qualifiedName }),
      });
      for (const clause of owner.heritageClauses ?? []) {
        const kind = clause.token === ast.SyntaxKind.ExtendsKeyword ? "extends" : "implements";
        if (kind === "implements" && !context.includeHeritageKinds) continue;
        for (const element of clause.types) clauses.push({ kind, derived, element });
      }
    }
    return { ...input, ast: sourceModuleAst(source, input.filePath, context, nodes, exported, relationOwners) };
  });
  const inheritance: InheritanceFact[] = clauses.map(({ derived, kind, element }) => {
    const target = resolvedTarget(element, resolution);
    const base = target && indexedReference(target);
    const { line, column } = locationOf(element);
    return {
      ...(context.includeHeritageKinds ? { kind } : {}),
      base, baseText: element.getText(), column, derived, line, resolved: base !== undefined,
    };
  });
  return {
    modules, classes, exports, sourceFiles, relationOwners, inheritance,
    objectMaps: objectMapsOf(session, variables, resolution, (node) => ({
      exported: exported.has(node), filePath: paths.get(node.getSourceFile())!, name: node.name.getText(),
    }), indexedReference, locationOf),
  };
}
