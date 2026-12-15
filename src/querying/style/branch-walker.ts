/** Purpose: Traverse function, conditional, and transparent style expression branches. */
import { Node as MorphNode, SyntaxKind } from "ts-morph";

import { rootStyleBindings, type StyleInputBindings } from "./input-provenance";

import type { StyleValueFacts } from "./values";
import type { StylePropertyOrigin } from "./property-metadata";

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

const visitFunctionBody = (
  node: MorphNode,
  facts: StyleValueFacts,
  seen: Set<MorphNode>,
  rootDirectory: string,
  bindings: StyleInputBindings,
  rootFunction: boolean,
  producers: readonly string[],
  producerTargets: readonly StylePropertyOrigin[],
  producerOccurrences: readonly StylePropertyOrigin[],
  selectors: readonly string[],
  visit: VisitStyle,
): boolean => {
  if (
    !MorphNode.isArrowFunction(node) &&
    !MorphNode.isFunctionDeclaration(node) &&
    !MorphNode.isFunctionExpression(node)
  )
    return false;
  const scopedBindings = rootFunction ? rootStyleBindings(node, bindings, rootDirectory) : bindings;
  const body = node.getBody();
  if (body === undefined) facts.unresolved.add(node.getText());
  if (body !== undefined && !MorphNode.isBlock(body))
    visit(body, facts, seen, rootDirectory, scopedBindings, false, producers, producerTargets, producerOccurrences, selectors);
  else
    for (const returned of body?.getDescendantsOfKind(SyntaxKind.ReturnStatement) ?? []) {
      const expression = returned.getExpression();
      if (expression !== undefined)
        visit(expression, facts, seen, rootDirectory, scopedBindings, false, producers, producerTargets, producerOccurrences, selectors);
    }
  return true;
};

export const visitStyleBranch = (
  node: MorphNode,
  facts: StyleValueFacts,
  seen: Set<MorphNode>,
  rootDirectory: string,
  bindings: StyleInputBindings,
  rootFunction: boolean,
  producers: readonly string[],
  producerTargets: readonly StylePropertyOrigin[],
  producerOccurrences: readonly StylePropertyOrigin[],
  selectors: readonly string[],
  visit: VisitStyle,
): boolean => {
  if (
    visitFunctionBody(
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
      visit,
    )
  )
    return true;
  if (MorphNode.isConditionalExpression(node)) {
    visit(node.getWhenTrue(), facts, seen, rootDirectory, bindings, false, producers, producerTargets, producerOccurrences, selectors);
    visit(node.getWhenFalse(), facts, seen, rootDirectory, bindings, false, producers, producerTargets, producerOccurrences, selectors);
    return true;
  }
  if (
    !MorphNode.isParenthesizedExpression(node) &&
    !MorphNode.isAsExpression(node) &&
    !MorphNode.isSatisfiesExpression(node)
  )
    return false;
  visit(
    node.getExpression(),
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
  return true;
};
