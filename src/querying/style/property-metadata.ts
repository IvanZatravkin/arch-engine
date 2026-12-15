/** Purpose: Resolve selector names and literal fragments for CSS property facts. */
import { Node as MorphNode, SyntaxKind, VariableDeclarationKind } from "ts-morph";

import { declarationsOf, projectPath } from "../symbols";

export type StyleScalar = string | number | boolean | null;

export interface StylePropertyOrigin {
  readonly column: number;
  readonly endColumn: number;
  readonly endLine: number;
  readonly filePath: string;
  readonly line: number;
}

export const originOf = (node: MorphNode, rootDirectory: string): StylePropertyOrigin => {
  const source = node.getSourceFile().compilerNode;
  const end = source.getLineAndCharacterOfPosition(node.getEnd());
  return {
    column: node.getStart() - node.getStartLinePos() + 1,
    endColumn: end.character + 1,
    endLine: end.line + 1,
    filePath: projectPath(node.getSourceFile(), rootDirectory),
    line: node.getStartLineNumber(),
  };
};

export const scopeOf = (node: MorphNode, rootDirectory: string): string => {
  const { column, filePath, line } = originOf(node, rootDirectory);
  return `${filePath}:${line}:${column}`;
};

export const literalValueOf = (node: MorphNode | undefined, seen = new Set<MorphNode>()): StyleScalar | undefined => {
  if (node === undefined || seen.has(node)) return undefined;
  seen.add(node);
  if (MorphNode.isParenthesizedExpression(node) || MorphNode.isAsExpression(node) ||
    MorphNode.isSatisfiesExpression(node) || MorphNode.isNonNullExpression(node))
    return literalValueOf(node.getExpression(), seen);
  if (MorphNode.isStringLiteral(node) || MorphNode.isNoSubstitutionTemplateLiteral(node)) return node.getLiteralText();
  if (MorphNode.isNumericLiteral(node)) return node.getLiteralValue();
  if (MorphNode.isPrefixUnaryExpression(node)) {
    const operand = node.getOperand();
    if (MorphNode.isNumericLiteral(operand)) {
      if (node.getOperatorToken() === SyntaxKind.MinusToken) return -operand.getLiteralValue();
      if (node.getOperatorToken() === SyntaxKind.PlusToken) return operand.getLiteralValue();
    }
  }
  if (node.getKindName() === "TrueKeyword") return true;
  if (node.getKindName() === "FalseKeyword") return false;
  if (node.getKindName() === "NullKeyword") return null;
  if (MorphNode.isIdentifier(node)) {
    const declaration = declarationsOf(node).find(MorphNode.isVariableDeclaration);
    if (declaration?.getVariableStatement()?.getDeclarationKind() === VariableDeclarationKind.Const)
      return literalValueOf(declaration.getInitializer(), seen);
  }
  return undefined;
};

type StyleSelectorPredicate = (name: string) => boolean;

export const selectorName = (
  name: string,
  isSelector: StyleSelectorPredicate | undefined,
): boolean =>
  /^[&@:>.#[*]/u.test(name) ||
  /(?:\s|[+~>])/u.test(name) ||
  isSelector?.(name) === true ||
  ["from", "to"].includes(name) ||
  /^\d+%$/u.test(name);

export const literalsOf = (node: MorphNode | undefined): string[] => {
  if (node === undefined) return [];
  return [node, ...node.getDescendants()].flatMap((candidate) => {
    if (
      MorphNode.isStringLiteral(candidate) ||
      MorphNode.isNoSubstitutionTemplateLiteral(candidate)
    )
      return [candidate.getLiteralText()];
    return MorphNode.isTemplateExpression(candidate)
      ? [
          candidate.getHead().getLiteralText(),
          ...candidate.getTemplateSpans().map((span) => span.getLiteral().getLiteralText()),
        ]
      : [];
  });
};

export type { StyleSelectorPredicate };
