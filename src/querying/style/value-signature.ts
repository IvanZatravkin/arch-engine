/** Purpose: Describe style-value AST structure for resolved capability comparison. */
import {
  type Expression,
  Node as MorphNode,
  SyntaxKind,
  type VariableDeclaration,
  VariableDeclarationKind,
} from "ts-morph";

import { declarationsOf, identitiesOf, identityKey } from "../symbols";

const parameterSignature = (node: MorphNode): string | undefined => {
  const declaration = node.getSymbol()?.getDeclarations()[0];
  const parameter = MorphNode.isParameterDeclaration(declaration)
    ? declaration
    : declaration?.getFirstAncestorByKind(SyntaxKind.Parameter);
  if (parameter === undefined) return undefined;
  const owner = parameter.getParent();
  if (
    !MorphNode.isArrowFunction(owner) &&
    !MorphNode.isFunctionDeclaration(owner) &&
    !MorphNode.isFunctionExpression(owner) &&
    !MorphNode.isMethodDeclaration(owner)
  )
    return undefined;
  return `parameter:${String(owner.getParameters().indexOf(parameter))}`;
};

const literalSignature = (node: MorphNode): string | undefined => {
  if (
    MorphNode.isStringLiteral(node) ||
    MorphNode.isNoSubstitutionTemplateLiteral(node) ||
    MorphNode.isNumericLiteral(node)
  )
    return `${node.getKindName()}:${JSON.stringify(node.getLiteralText())}`;
  if (
    node.getKind() === SyntaxKind.TrueKeyword ||
    node.getKind() === SyntaxKind.FalseKeyword ||
    node.getKind() === SyntaxKind.NullKeyword
  )
    return node.getKindName();
  return undefined;
};

const immutableValueOf = (
  node: MorphNode,
): { readonly declaration: VariableDeclaration; readonly initializer: Expression } | undefined => {
  const declaration = declarationsOf(node).find(MorphNode.isVariableDeclaration);
  const initializer = declaration?.getInitializer();
  return declaration !== undefined &&
    initializer !== undefined &&
    declaration.getVariableStatement()?.getDeclarationKind() === VariableDeclarationKind.Const
    ? { declaration, initializer }
    : undefined;
};

const signatureOf = (
  node: MorphNode | undefined,
  rootDirectory: string,
  seen: Set<MorphNode>,
): string => {
  if (node === undefined) return "undefined";
  if (
    MorphNode.isParenthesizedExpression(node) ||
    MorphNode.isAsExpression(node) ||
    MorphNode.isSatisfiesExpression(node) ||
    MorphNode.isNonNullExpression(node)
  )
    return signatureOf(node.getExpression(), rootDirectory, seen);
  const literal = literalSignature(node);
  if (literal !== undefined) return literal;
  if (MorphNode.isIdentifier(node)) {
    const parameter = parameterSignature(node);
    if (parameter !== undefined) return parameter;
    const immutable = immutableValueOf(node);
    if (immutable !== undefined && !seen.has(immutable.declaration)) {
      seen.add(immutable.declaration);
      const signature = signatureOf(immutable.initializer, rootDirectory, seen);
      seen.delete(immutable.declaration);
      return signature;
    }
  const identity = identitiesOf(node, rootDirectory).at(0);
    return identity === undefined ? "unresolved-identifier" : `symbol:${identityKey(identity)}`;
  }
  if (MorphNode.isPropertyAccessExpression(node))
    return `member:${signatureOf(node.getExpression(), rootDirectory, seen)}.${node.getName()}`;
  if (MorphNode.isElementAccessExpression(node))
    return `element:${signatureOf(node.getExpression(), rootDirectory, seen)}[${signatureOf(node.getArgumentExpression(), rootDirectory, seen)}]`;
  if (MorphNode.isCallExpression(node))
    return `call:${signatureOf(node.getExpression(), rootDirectory, seen)}(${node
      .getArguments()
      .map((argument) => signatureOf(argument, rootDirectory, seen))
      .join(",")})`;
  return `${node.getKindName()}(${node
    .getChildren()
    .map((child) => signatureOf(child, rootDirectory, seen))
    .join(",")})`;
};

const styleValueSignature = (node: MorphNode | undefined, rootDirectory: string): string =>
  signatureOf(node, rootDirectory, new Set());

export { styleValueSignature };
