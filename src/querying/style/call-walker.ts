/** Purpose: Resolve style helper calls and finite recipe-map branches. */
import * as ast from "typescript7/ast";
import { identityKey } from "../ts7-symbols";
import { calledStyleBindings } from "./input-provenance";
import { originOf } from "./property-metadata";
import type { StylePath, VisitStyle } from "./value-walker";

function visitRecipeMap(
  call: ast.CallExpression, expression: ast.ElementAccessExpression, path: StylePath, visit: VisitStyle,
): void {
  const { lookup, facts } = path;
  const declaration = lookup.declarations(expression.expression).find(ast.isVariableDeclaration);
  let initializer = declaration?.initializer;
  while (initializer && (ast.isAsExpression(initializer) || ast.isParenthesizedExpression(initializer) ||
    ast.isSatisfiesExpression(initializer))) initializer = initializer.expression;
  if (!declaration || !initializer || !ast.isObjectLiteralExpression(initializer)) {
    facts.unresolved.add(expression.getText());
    return;
  }
  lookup.prime([initializer]);
  for (const property of initializer.properties) {
    if (!ast.isPropertyAssignment(property)) continue;
    const value = property.initializer;
    visit(value, {
      ...path,
      rootFunction: false,
      bindings: calledStyleBindings(value, call, path.bindings, lookup),
      producerTargets: [...path.producerTargets, originOf(declaration, lookup)],
      producerOccurrences: [...path.producerOccurrences, originOf(call, lookup)],
    });
  }
}

export function visitStyleCall(node: ast.CallExpression, path: StylePath, visit: VisitStyle): void {
  const { lookup, facts } = path;
  const { expression } = node;
  const declaration = lookup.declarations(expression).find((candidate) =>
    ast.isFunctionDeclaration(candidate) || ast.isVariableDeclaration(candidate));
  const identity = lookup.identities(expression).at(0);
  if (declaration && identity) {
    lookup.prime([declaration]);
    const key = identityKey(identity);
    facts.calls.add(key);
    visit(declaration, {
      ...path,
      bindings: calledStyleBindings(declaration, node, path.bindings, lookup),
      rootFunction: false,
      producers: [...path.producers, key],
      producerTargets: [...path.producerTargets, originOf(declaration, lookup)],
      producerOccurrences: [...path.producerOccurrences, originOf(node, lookup)],
    });
  } else if (ast.isElementAccessExpression(expression)) visitRecipeMap(node, expression, path, visit);
  else if (ast.isCallExpression(expression)) visit(expression, { ...path, rootFunction: false });
  else facts.unresolved.add(node.getText());
}
