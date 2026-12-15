/** Purpose: Resolve style helper calls and finite recipe-map branches. */
import { Node as MorphNode, type CallExpression, type ElementAccessExpression } from "ts-morph";

import { declarationsOf, identitiesOf, identityKey } from "../symbols";

import { calledStyleBindings, type StyleInputBindings } from "./input-provenance";
import { originOf, type StylePropertyOrigin } from "./property-metadata";

import type { StyleValueFacts } from "./values";

type VisitStyle = (
  node: MorphNode,
  facts: StyleValueFacts,
  seen: Set<MorphNode>,
  rootDirectory: string,
  bindings: StyleInputBindings,
  rootFunction: boolean,
  producers?: readonly string[],
  producerTargets?: readonly StylePropertyOrigin[],
  producerOccurrences?: readonly StylePropertyOrigin[],
  selectors?: readonly string[],
) => void;

const visitRecipeMap = (
  call: CallExpression,
  expression: ElementAccessExpression,
  facts: StyleValueFacts,
  seen: Set<MorphNode>,
  rootDirectory: string,
  bindings: StyleInputBindings,
  producers: readonly string[],
  producerTargets: readonly StylePropertyOrigin[],
  producerOccurrences: readonly StylePropertyOrigin[],
  selectors: readonly string[],
  visit: VisitStyle,
): void => {
  const declaration = declarationsOf(expression.getExpression()).find(
    MorphNode.isVariableDeclaration,
  );
  let initializer = declaration?.getInitializer();
  while (
    initializer !== undefined &&
    (MorphNode.isAsExpression(initializer) ||
      MorphNode.isParenthesizedExpression(initializer) ||
      MorphNode.isSatisfiesExpression(initializer))
  )
    initializer = initializer.getExpression();
  if (!MorphNode.isObjectLiteralExpression(initializer)) {
    facts.unresolved.add(expression.getText());
    return;
  }
  for (const property of initializer.getProperties())
    if (MorphNode.isPropertyAssignment(property)) {
      const value = property.getInitializer();
      if (value !== undefined)
        visit(value, facts, seen, rootDirectory, bindings, false, producers,
          declaration === undefined ? producerTargets : [...producerTargets, originOf(declaration, rootDirectory)],
          [...producerOccurrences, originOf(call, rootDirectory)], selectors);
    }
};

const visitStyleCall = (
  node: CallExpression,
  facts: StyleValueFacts,
  seen: Set<MorphNode>,
  rootDirectory: string,
  bindings: StyleInputBindings,
  producers: readonly string[],
  producerTargets: readonly StylePropertyOrigin[],
  producerOccurrences: readonly StylePropertyOrigin[],
  selectors: readonly string[],
  visit: VisitStyle,
): void => {
  const expression = node.getExpression();
  const declaration = declarationsOf(expression).find(
    (candidate) =>
      MorphNode.isFunctionDeclaration(candidate) || MorphNode.isVariableDeclaration(candidate),
  );
  const identity = identitiesOf(expression, rootDirectory).at(0);
  if (declaration !== undefined && identity !== undefined) {
    const key = identityKey(identity);
    facts.calls.add(key);
    visit(
      declaration,
      facts,
      seen,
      rootDirectory,
      calledStyleBindings(declaration, node, bindings, rootDirectory),
      false,
      [...producers, key],
      [...producerTargets, originOf(declaration, rootDirectory)],
      [...producerOccurrences, originOf(node, rootDirectory)],
      selectors,
    );
  } else if (MorphNode.isElementAccessExpression(expression))
    visitRecipeMap(node, expression, facts, seen, rootDirectory, bindings, producers, producerTargets, producerOccurrences, selectors, visit);
  else if (MorphNode.isCallExpression(expression))
    visit(expression, facts, seen, rootDirectory, bindings, false, producers, producerTargets, producerOccurrences, selectors);
  else facts.unresolved.add(node.getText());
};

export { visitStyleCall };
