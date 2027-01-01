/** Purpose: Resolve selector names and literal fragments for CSS property facts. */
import * as ast from "typescript7/ast";
import { legacyPosition } from "../legacy-position";
import { isConst, type StyleBindings } from "./bindings";

export type StyleScalar = string | number | boolean | null;

export interface StylePropertyOrigin {
  readonly column: number;
  readonly endColumn: number;
  readonly endLine: number;
  readonly filePath: string;
  readonly line: number;
}

export const originOf = (node: ast.Node, lookup: StyleBindings): StylePropertyOrigin => {
  const source = node.getSourceFile();
  const end = source.getLineAndCharacterOfPosition(node.getEnd());
  return {
    ...legacyPosition(node),
    endColumn: end.character + 1,
    endLine: end.line + 1,
    filePath: lookup.path(source),
  };
};

export const scopeOf = (node: ast.Node, lookup: StyleBindings): string => {
  const { column, filePath, line } = originOf(node, lookup);
  return `${filePath}:${line}:${column}`;
};

export const literalValueOf = (node: ast.Node | undefined, lookup: StyleBindings, seen = new Set<ast.Node>()): StyleScalar | undefined => {
  if (node === undefined || seen.has(node)) return undefined;
  seen.add(node);
  if (ast.isParenthesizedExpression(node) || ast.isAsExpression(node) ||
    ast.isSatisfiesExpression(node) || ast.isNonNullExpression(node))
    return literalValueOf(node.expression, lookup, seen);
  if (ast.isStringLiteral(node) || ast.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ast.isNumericLiteral(node)) return Number(node.text);
  if (ast.isPrefixUnaryExpression(node)) {
    const operand = node.operand;
    if (ast.isNumericLiteral(operand)) {
      if (node.operator === ast.SyntaxKind.MinusToken) return -Number(operand.text);
      if (node.operator === ast.SyntaxKind.PlusToken) return Number(operand.text);
    }
  }
  if (node.kind === ast.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ast.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ast.SyntaxKind.NullKeyword) return null;
  if (ast.isIdentifier(node)) {
    const declaration = lookup.declarations(node).find(ast.isVariableDeclaration);
    if (declaration && isConst(declaration))
      return literalValueOf(declaration.initializer, lookup, seen);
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

export const literalsOf = (node: ast.Node | undefined): string[] => {
  if (node === undefined) return [];
  const literals: string[] = [];
  function visit(candidate: ast.Node): void {
    if (ast.isStringLiteralLikeNode(candidate)) literals.push(candidate.text);
    if (ast.isTemplateExpression(candidate))
      literals.push(candidate.head.text, ...candidate.templateSpans.map((span) => span.literal.text));
    candidate.forEachChild(visit);
  }
  visit(node);
  return literals;
};

export type { StyleSelectorPredicate };
