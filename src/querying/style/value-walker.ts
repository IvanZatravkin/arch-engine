/** Purpose: Resolve authored CSS values, selectors, helpers, and unresolved producers. */
import * as ast from "typescript7/ast";
import { identityKey } from "../ts7-symbols";
import type { StyleBindings } from "./bindings";
import { visitStyleBranch } from "./branch-walker";
import { visitStyleCall } from "./call-walker";
import { staticPropertyName, styleInputsOf, type StyleInputBindings } from "./input-provenance";
import { literalValueOf, literalsOf, originOf, scopeOf, selectorName, type StylePropertyOrigin, type StyleSelectorPredicate } from "./property-metadata";
import { styleValueSignature } from "./value-signature";
import type { StyleValueFacts } from "./values";

export interface StylePath {
  readonly lookup: StyleBindings;
  readonly facts: StyleValueFacts;
  readonly seen: Set<ast.Node>;
  readonly bindings: StyleInputBindings;
  readonly rootFunction: boolean;
  readonly producers: readonly string[];
  readonly producerTargets: readonly StylePropertyOrigin[];
  readonly producerOccurrences: readonly StylePropertyOrigin[];
  readonly selectors: readonly string[];
}

export type VisitStyle = (node: ast.Node, path: StylePath) => void;

function isStructuredValue(node: ast.Node, lookup: StyleBindings, seen = new Set<ast.Node>()): boolean {
  if (seen.has(node)) return false;
  seen.add(node);
  if (ast.isObjectLiteralExpression(node) || ast.isArrayLiteralExpression(node) ||
    ast.isArrowFunction(node) || ast.isFunctionExpression(node) || ast.isFunctionDeclaration(node)) return true;
  if (ast.isParenthesizedExpression(node) || ast.isAsExpression(node) ||
    ast.isSatisfiesExpression(node) || ast.isNonNullExpression(node))
    return isStructuredValue(node.expression, lookup, seen);
  if (!ast.isIdentifier(node) && !ast.isPropertyAccessExpression(node)) return false;
  return lookup.declarations(node).some((declaration) =>
    (ast.isVariableDeclaration(declaration) || ast.isPropertyDeclaration(declaration)) &&
    declaration.initializer !== undefined && isStructuredValue(declaration.initializer, lookup, seen));
}

function visitObject(node: ast.ObjectLiteralExpression, path: StylePath): void {
  const { facts, lookup, bindings, selectors, producers, producerTargets, producerOccurrences } = path;
  const declarationScope = scopeOf(node, lookup);
  const child = { ...path, rootFunction: false };
  for (const property of node.properties) {
    if (ast.isSpreadAssignment(property)) {
      visitStyle(property.expression, child);
      continue;
    }
    const shorthand = ast.isShorthandPropertyAssignment(property);
    if (!shorthand && !ast.isPropertyAssignment(property)) continue;
    const name = ast.isComputedPropertyName(property.name)
      ? staticPropertyName(property.name.expression, lookup)
      : property.name.getText().replace(/^['"]|['"]$/gu, "");
    if (name === undefined) {
      facts.unresolved.add(property.getText());
      continue;
    }
    const value = shorthand ? lookup.shorthand(property) : property.initializer;
    if (!shorthand && selectorName(name, facts.isSelector)) {
      visitStyle(value, { ...child, selectors: [...selectors, name] });
      continue;
    }
    const literalValue = literalValueOf(value, lookup);
    const origin = originOf(property, lookup);
    if (literalValue === undefined && !isStructuredValue(value, lookup)) facts.unknownValues.push(origin);
    facts.properties.push({
      declarationScope,
      inputs: styleInputsOf(value, bindings, lookup),
      line: origin.line,
      literals: shorthand ? [] : literalsOf(value),
      literalValue, name, origin, producers, producerTargets, producerOccurrences, selectors,
      value: shorthand ? name : value.getText(),
      valueSignature: styleValueSignature(value, lookup),
    });
    if (shorthand) continue;
    if (ast.isObjectLiteralExpression(value)) visitObject(value, child);
    if (ast.isCallExpression(value))
      visitStyle(value, { ...child, facts: { ...facts, properties: [], unresolved: new Set() } });
  }
}

function visitReference(node: ast.Node, path: StylePath): void {
  const { lookup, facts } = path;
  const declaration = lookup.declarations(node).at(0);
  if (!declaration) {
    facts.unresolved.add(node.getText());
    return;
  }
  lookup.prime([declaration]);
  const identity = lookup.identities(node).at(0);
  if (identity) facts.calls.add(identityKey(identity));
  visitStyle(declaration, {
    ...path,
    producers: identity ? [...path.producers, identityKey(identity)] : path.producers,
    producerTargets: [...path.producerTargets, originOf(declaration, lookup)],
    producerOccurrences: [...path.producerOccurrences, originOf(node, lookup)],
  });
}

function visitStyle(node: ast.Node, path: StylePath): void {
  const { facts, seen } = path;
  if (seen.has(node)) return;
  seen.add(node);
  if (ast.isObjectLiteralExpression(node)) visitObject(node, path);
  else if (ast.isArrayLiteralExpression(node))
    for (const element of node.elements) visitStyle(element, path);
  else if (ast.isCallExpression(node)) visitStyleCall(node, path, visitStyle);
  else if (ast.isVariableDeclaration(node)) {
    if (node.initializer) visitStyle(node.initializer, path);
    else facts.unresolved.add(node.getText());
  } else if (ast.isIdentifier(node) || ast.isPropertyAccessExpression(node)) visitReference(node, path);
  else if (!visitStyleBranch(node, path, visitStyle) && node.kind !== ast.SyntaxKind.UndefinedKeyword)
    facts.unresolved.add(node.getText());
  seen.delete(node);
}

export function collectStyleValues(
  styles: readonly ast.Node[], lookup: StyleBindings, isSelector: StyleSelectorPredicate | undefined,
): StyleValueFacts {
  const facts: StyleValueFacts = { calls: new Set(), isSelector, properties: [], unresolved: new Set(), unknownValues: [] };
  lookup.prime(styles);
  for (const style of styles) visitStyle(style, {
    facts, lookup, bindings: new Map(), seen: new Set(), rootFunction: true,
    producers: [], producerTargets: [], producerOccurrences: [], selectors: [],
  });
  return facts;
}
