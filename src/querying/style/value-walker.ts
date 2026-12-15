/** Purpose: Resolve authored CSS values, selectors, helpers, and unresolved producers. */
import { Node as MorphNode, SyntaxKind, VariableDeclarationKind, type PropertyAssignment, type ShorthandPropertyAssignment } from "ts-morph";

import { declarationsOf, identitiesOf, identityKey, resolvedSymbol } from "../symbols";

import { visitStyleBranch } from "./branch-walker";
import { visitStyleCall } from "./call-walker";
import { staticPropertyName, styleInputsOf, type StyleInputBindings } from "./input-provenance";
import { literalValueOf, literalsOf, originOf, scopeOf, selectorName, type StylePropertyOrigin, type StyleSelectorPredicate } from "./property-metadata";
import { styleValueSignature } from "./value-signature";

import type { StyleValueFacts } from "./values";

const visitObject = (
  node: MorphNode,
  facts: StyleValueFacts,
  seen: Set<MorphNode>,
  rootDirectory: string,
  bindings: StyleInputBindings,
  producers: readonly string[],
  producerTargets: readonly StylePropertyOrigin[],
  producerOccurrences: readonly StylePropertyOrigin[],
  selectors: readonly string[],
): void => {
  if (!MorphNode.isObjectLiteralExpression(node)) return;
  const declarationScope = scopeOf(node, rootDirectory);
  for (const property of node.getProperties()) {
    if (MorphNode.isSpreadAssignment(property))
      visitStyle(
        property.getExpression(),
        facts,
        seen,
        rootDirectory,
        bindings,
        false,
        producers,
        producerTargets,
        producerOccurrences,
        selectors,
      );
    else if (MorphNode.isShorthandPropertyAssignment(property)) {
      const value = shorthandValueNode(property);
      recordUnknownValue(value, property, facts, rootDirectory);
      facts.properties.push({
        inputs: styleInputsOf(value, bindings, rootDirectory),
        declarationScope,
        line: property.getStartLineNumber(),
        literals: [],
        literalValue: literalValueOf(value),
        name: property.getName(),
        origin: originOf(property, rootDirectory),
        producers,
        producerTargets,
        producerOccurrences,
        selectors,
        value: property.getName(),
        valueSignature: styleValueSignature(value, rootDirectory),
      });
    } else if (MorphNode.isPropertyAssignment(property))
      visitProperty(property, facts, seen, rootDirectory, bindings, producers, producerTargets, producerOccurrences, selectors);
  }
};

const shorthandValueNode = (property: ShorthandPropertyAssignment): MorphNode => {
  const name = property.getNameNode();
  const declaration = resolvedSymbol(property.getValueSymbol())?.getValueDeclaration();
  if (MorphNode.isVariableDeclaration(declaration))
    return declaration.getVariableStatement()?.getDeclarationKind() === VariableDeclarationKind.Const
      ? declaration.getInitializer() ?? name
      : declaration.getNameNode();
  if (MorphNode.isParameterDeclaration(declaration) || MorphNode.isBindingElement(declaration)) return declaration.getNameNode();
  return name;
};

const recordUnknownValue = (node: MorphNode | undefined, property: MorphNode, facts: StyleValueFacts, rootDirectory: string): void => {
  if (node === undefined || literalValueOf(node) !== undefined || isStructuredValue(node)) return;
  facts.unknownValues.push(originOf(property, rootDirectory));
};

const isStructuredValue = (node: MorphNode, seen = new Set<MorphNode>()): boolean => {
  if (seen.has(node)) return false;
  seen.add(node);
  if (MorphNode.isObjectLiteralExpression(node) || MorphNode.isArrayLiteralExpression(node) ||
    MorphNode.isArrowFunction(node) || MorphNode.isFunctionExpression(node) || MorphNode.isFunctionDeclaration(node)) return true;
  if (MorphNode.isParenthesizedExpression(node) || MorphNode.isAsExpression(node) ||
    MorphNode.isSatisfiesExpression(node) || MorphNode.isNonNullExpression(node))
    return isStructuredValue(node.getExpression(), seen);
  if (!MorphNode.isIdentifier(node) && !MorphNode.isPropertyAccessExpression(node)) return false;
  return declarationsOf(node).some((declaration) => {
    if (!MorphNode.isVariableDeclaration(declaration) && !MorphNode.isPropertyDeclaration(declaration)) return false;
    const initializer = declaration.getInitializer();
    return initializer !== undefined && isStructuredValue(initializer, seen);
  });
};

const visitProperty = (
  property: PropertyAssignment,
  facts: StyleValueFacts,
  seen: Set<MorphNode>,
  rootDirectory: string,
  bindings: StyleInputBindings,
  producers: readonly string[],
  producerTargets: readonly StylePropertyOrigin[],
  producerOccurrences: readonly StylePropertyOrigin[],
  selectors: readonly string[],
): void => {
  const nameNode = property.getNameNode();
  const initializer = property.getInitializer();
  if (MorphNode.isComputedPropertyName(nameNode)) {
    const expression = nameNode.getExpression();
    const computedName = staticPropertyName(expression, rootDirectory);
    if (computedName === undefined) facts.unresolved.add(property.getText());
    else if (selectorName(computedName, facts.isSelector))
      visitStyle(
        property.getInitializerOrThrow(),
        facts,
        seen,
        rootDirectory,
        bindings,
        false,
        producers,
        producerTargets,
        producerOccurrences,
        [...selectors, computedName],
      );
    else {
      recordUnknownValue(initializer, property, facts, rootDirectory);
      facts.properties.push({
        inputs: styleInputsOf(property.getInitializer(), bindings, rootDirectory),
        declarationScope: scopeOf(property.getParent(), rootDirectory),
        line: property.getStartLineNumber(),
        literals: literalsOf(property.getInitializer()),
        literalValue: literalValueOf(property.getInitializer()),
        name: computedName,
        origin: originOf(property, rootDirectory),
        producers,
        producerTargets,
        producerOccurrences,
        selectors,
        value: property.getInitializer()?.getText() ?? "",
        valueSignature: styleValueSignature(property.getInitializer(), rootDirectory),
      });
    }
    return;
  }
  const name = property.getName().replace(/^['"]|['"]$/gu, "");
  if (selectorName(name, facts.isSelector)) {
    if (initializer !== undefined)
      visitStyle(initializer, facts, seen, rootDirectory, bindings, false, producers, producerTargets,
        producerOccurrences, [...selectors, name]);
    return;
  }
  recordUnknownValue(initializer, property, facts, rootDirectory);
  facts.properties.push({
    inputs: styleInputsOf(initializer, bindings, rootDirectory),
    declarationScope: scopeOf(property.getParent(), rootDirectory),
    line: property.getStartLineNumber(),
    literals: literalsOf(initializer),
    literalValue: literalValueOf(initializer),
    name,
    origin: originOf(property, rootDirectory),
    producers,
    producerTargets,
    producerOccurrences,
    selectors,
    value: initializer?.getText() ?? "",
    valueSignature: styleValueSignature(initializer, rootDirectory),
  });
  if (initializer !== undefined) {
    visitObject(initializer, facts, seen, rootDirectory, bindings, producers, producerTargets, producerOccurrences, selectors);
    if (MorphNode.isCallExpression(initializer))
      visitStyle(
        initializer,
        { calls: facts.calls, isSelector: facts.isSelector, properties: [], unresolved: new Set(), unknownValues: facts.unknownValues },
        seen,
        rootDirectory,
        bindings,
        false,
        producers,
        producerTargets,
        producerOccurrences,
        selectors,
      );
  }
};

const visitStyle = (
  node: MorphNode,
  facts: StyleValueFacts,
  seen: Set<MorphNode>,
  rootDirectory: string,
  bindings: StyleInputBindings = new Map(),
  rootFunction = true,
  producers: readonly string[] = [],
  producerTargets: readonly StylePropertyOrigin[] = [],
  producerOccurrences: readonly StylePropertyOrigin[] = [],
  selectors: readonly string[] = [],
): void => {
  if (seen.has(node)) return;
  seen.add(node);
  if (MorphNode.isObjectLiteralExpression(node))
    visitObject(node, facts, seen, rootDirectory, bindings, producers, producerTargets, producerOccurrences, selectors);
  else if (MorphNode.isArrayLiteralExpression(node))
    for (const element of node.getElements())
      visitStyle(element, facts, seen, rootDirectory, bindings, rootFunction, producers, producerTargets, producerOccurrences, selectors);
  else if (MorphNode.isCallExpression(node))
    visitStyleCall(node, facts, seen, rootDirectory, bindings, producers, producerTargets, producerOccurrences, selectors, visitStyle);
  else if (MorphNode.isVariableDeclaration(node)) {
    const initializer = node.getInitializer();
    if (initializer !== undefined)
      visitStyle(
        initializer,
        facts,
        seen,
        rootDirectory,
        bindings,
        rootFunction,
        producers,
        producerTargets,
        producerOccurrences,
        selectors,
      );
    else facts.unresolved.add(node.getText());
  } else if (MorphNode.isIdentifier(node) || MorphNode.isPropertyAccessExpression(node))
    visitReference(node, facts, seen, rootDirectory, bindings, rootFunction, producers, producerTargets, producerOccurrences, selectors);
  else {
    const handled = visitStyleBranch(
      node,
      facts,
      seen,
      rootDirectory,
      bindings,
      rootFunction,
      producers,
      producerTargets,
      producerOccurrences,
      selectors,
      visitStyle,
    );
    if (!handled && node.getKind() !== SyntaxKind.UndefinedKeyword)
      facts.unresolved.add(node.getText());
  }
  seen.delete(node);
};

const visitReference = (
  node: MorphNode,
  facts: StyleValueFacts,
  seen: Set<MorphNode>,
  rootDirectory: string,
  bindings: StyleInputBindings,
  rootFunction: boolean,
  producers: readonly string[],
  producerTargets: readonly import("./property-metadata").StylePropertyOrigin[],
  producerOccurrences: readonly import("./property-metadata").StylePropertyOrigin[],
  selectors: readonly string[],
): void => {
  const declaration = declarationsOf(node).at(0);
  const identity = identitiesOf(node, rootDirectory).at(0);
  if (declaration === undefined) facts.unresolved.add(node.getText());
  else {
    const next = identity === undefined ? producers : [...producers, identityKey(identity)];
    const target = originOf(declaration, rootDirectory);
    const occurrence = originOf(node, rootDirectory);
    if (identity !== undefined) facts.calls.add(identityKey(identity));
    visitStyle(declaration, facts, seen, rootDirectory, bindings, rootFunction, next, [...producerTargets, target], [...producerOccurrences, occurrence], selectors);
  }
};

const collectStyleValues = (
  styles: readonly MorphNode[],
  rootDirectory: string,
  isSelector: StyleSelectorPredicate | undefined,
): StyleValueFacts => {
  const facts: StyleValueFacts = { calls: new Set(), isSelector, properties: [], unresolved: new Set(), unknownValues: [] };
  for (const style of styles) visitStyle(style, facts, new Set(), rootDirectory);
  return facts;
};

export { collectStyleValues };
