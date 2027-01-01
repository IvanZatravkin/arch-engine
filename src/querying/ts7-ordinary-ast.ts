/** Purpose: Project ordinary declaration facts with their historical ordering, starts and optional ends. */
import * as ast from "typescript7/ast";
import type { Node, SourceFile } from "typescript7/ast";

import type { QueryContext } from "./index";
import { legacyPosition } from "./legacy-position";
import type { SourceDeclarationFact, SourceDeclarationKind, SourceModuleAst, SymbolDeclarationRef } from "./source-tree-facts";
import { declarationKind as indexedKind, nameOf, qualifiedName, topLevel } from "./ts7-evidence/declarations";

export function declarationKind(node: Node): SourceDeclarationKind | undefined {
  if (ast.isVariableDeclaration(node)) return "variable";
  const kind = indexedKind(node);
  return kind === "method" || kind === "property" || kind === "constructor" ? "member" : kind;
}

export const memberName = (node: Node): string | undefined =>
  ast.isEnumMember(node) || declarationKind(node) === "member" ? nameOf(node) : undefined;

export const declarationName = (node: Node): string | undefined => {
  const kind = declarationKind(node);
  return kind && kind !== "member" ? nameOf(node) ?? "default" : undefined;
};

export const endOf = (node: Node) => {
  const { line, character } = node.getSourceFile().getLineAndCharacterOfPosition(node.getEnd());
  return { endColumn: character + 1, endLine: line + 1 };
};

export const locationOf = (node: Node, ends = false) => {
  const { column, line } = legacyPosition(node);
  return { column, line, ...(ends ? endOf(node) : {}) };
};

export const qualifiedNameOf = (node: Node, name?: string): string | undefined =>
  topLevel(node) ? undefined : qualifiedName(node, name ?? declarationName(node) ?? "", (scope, label) => {
    const { line, column } = legacyPosition(scope);
    return `<${label}@${line}:${column}>`;
  });

function signatureOf(node: Node): string {
  if (ast.isFunctionLikeDeclaration(node) && node.body && ast.isBlock(node.body)) {
    return node.getSourceFile().text.slice(node.getStart(), node.body.getStart()).trimEnd();
  }
  const kind = ast.isClassLikeDeclaration(node) ? ast.SyntaxKind.OpenBraceToken
    : ast.isVariableDeclaration(node) ? ast.SyntaxKind.EqualsToken : undefined;
  const end = kind === undefined ? undefined : node.getChildren().find((token) => token.kind === kind);
  return end ? node.getSourceFile().text.slice(node.getStart(), end.getStart()).trimEnd() : node.getText();
}

export const topDeclarations = (source: SourceFile): Node[] =>
  source.statements.flatMap((node): Node[] => {
    if (ast.isVariableStatement(node)) return [...node.declarationList.declarations];
    return declarationKind(node) ? [node] : [];
  });

export function sourceModuleAst(
  source: SourceFile, filePath: string, context: QueryContext, nodes: Node[],
  exported: ReadonlyMap<Node, Set<string>>, owners?: Map<Node, SymbolDeclarationRef>,
): SourceModuleAst {
  if (owners) {
    const members = nodes.flatMap((node): Node[] => ast.isClassLikeDeclaration(node) ||
      ast.isInterfaceDeclaration(node) || ast.isEnumDeclaration(node) ? [...node.members] : []);
    nodes.push(...members);
  }
  const declarations: SourceDeclarationFact[] = [];
  for (const node of nodes) {
    const member = owners && memberName(node);
    const kind = member === undefined ? declarationKind(node) : "member";
    const name = member ?? declarationName(node);
    if (!kind || name === undefined) continue;
    const names = exported.get(node);
    const qualifiedName = qualifiedNameOf(node, name);
    const identity = { filePath, kind, name, ...(qualifiedName === undefined ? {} : { qualifiedName }) };
    const location = locationOf(node, context.includeEndPositions);
    owners?.set(node, { ...identity, ...location });
    declarations.push({
      ...location, defaultExport: names?.has("default") ?? false, exported: names !== undefined, ...identity,
      ...(context.includeDeclarationSignatures ? { signature: signatureOf(node) } : {}),
    });
  }
  if (owners) {
    const owner = { filePath, kind: "module", name: "<module>", line: 1, column: 1 } as const;
    owners.set(source, owner);
    declarations.push({ ...owner, exported: false, defaultExport: false });
  }
  return {
    declarations,
    exportedDeclarations: declarations.filter(({ exported }) => exported),
    passThrough: source.statements.every((node) => ast.isExportDeclaration(node) || ast.isImportDeclaration(node) ||
      (ast.isExpressionStatement(node) && ast.isStringLiteral(node.expression))),
  };
}
