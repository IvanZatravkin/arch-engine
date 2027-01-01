/** Purpose: Describe style-value AST structure for resolved capability comparison. */
import * as ast from "typescript7/ast";
import { identityKey } from "../ts7-symbols";
import { isConst, type StyleBindings } from "./bindings";

const parameterSignature = (node: ast.Node, lookup: StyleBindings): string | undefined => {
  for (let declaration = lookup.declarations(node)[0]; declaration; declaration = declaration.parent) {
    if (!ast.isParameterDeclaration(declaration)) continue;
    const owner = declaration.parent;
    if (ast.isArrowFunction(owner) || ast.isFunctionDeclaration(owner) ||
      ast.isFunctionExpression(owner) || ast.isMethodDeclaration(owner))
      return `parameter:${owner.parameters.indexOf(declaration)}`;
    break;
  }
  return undefined;
};

const literalSignature = (node: ast.Node): string | undefined => {
  if (
    ast.isStringLiteral(node) ||
    ast.isNoSubstitutionTemplateLiteral(node) ||
    ast.isNumericLiteral(node)
  )
    return `${ast.formatSyntaxKind(node.kind)}:${JSON.stringify(node.text)}`;
  if (
    node.kind === ast.SyntaxKind.TrueKeyword ||
    node.kind === ast.SyntaxKind.FalseKeyword ||
    node.kind === ast.SyntaxKind.NullKeyword
  )
    return ast.formatSyntaxKind(node.kind);
  return undefined;
};

const immutableValueOf = (
  node: ast.Node, lookup: StyleBindings,
): { readonly declaration: ast.VariableDeclaration; readonly initializer: ast.Expression } | undefined => {
  const declaration = lookup.declarations(node).find(ast.isVariableDeclaration);
  const initializer = declaration?.initializer;
  return declaration !== undefined &&
    initializer !== undefined &&
    isConst(declaration)
    ? { declaration, initializer }
    : undefined;
};

const signatureOf = (
  node: ast.Node | undefined,
  lookup: StyleBindings,
  seen: Set<ast.Node>,
): string => {
  if (node === undefined) return "undefined";
  if (
    ast.isParenthesizedExpression(node) ||
    ast.isAsExpression(node) ||
    ast.isSatisfiesExpression(node) ||
    ast.isNonNullExpression(node)
  )
    return signatureOf(node.expression, lookup, seen);
  const literal = literalSignature(node);
  if (literal !== undefined) return literal;
  if (ast.isIdentifier(node)) {
    const parameter = parameterSignature(node, lookup);
    if (parameter !== undefined) return parameter;
    const immutable = immutableValueOf(node, lookup);
    if (immutable !== undefined && !seen.has(immutable.declaration)) {
      seen.add(immutable.declaration);
      const signature = signatureOf(immutable.initializer, lookup, seen);
      seen.delete(immutable.declaration);
      return signature;
    }
    const identity = lookup.identities(node).at(0);
    return identity === undefined ? "unresolved-identifier" : `symbol:${identityKey(identity)}`;
  }
  if (ast.isPropertyAccessExpression(node))
    return `member:${signatureOf(node.expression, lookup, seen)}.${node.name.text}`;
  if (ast.isElementAccessExpression(node))
    return `element:${signatureOf(node.expression, lookup, seen)}[${signatureOf(node.argumentExpression, lookup, seen)}]`;
  if (ast.isCallExpression(node))
    return `call:${signatureOf(node.expression, lookup, seen)}(${node
      .arguments
      .map((argument) => signatureOf(argument, lookup, seen))
      .join(",")})`;
  return `${ast.formatSyntaxKind(node.kind)}(${node
    .getChildren()
    .map((child) => signatureOf(child, lookup, seen))
    .join(",")})`;
};

const styleValueSignature = (node: ast.Node | undefined, lookup: StyleBindings): string =>
  signatureOf(node, lookup, new Set());

export { styleValueSignature };
