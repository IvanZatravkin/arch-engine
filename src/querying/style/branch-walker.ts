/** Purpose: Traverse function, conditional, and transparent style expression branches. */
import * as ast from "typescript7/ast";

import { rootStyleBindings } from "./input-provenance";
import type { StylePath, VisitStyle } from "./value-walker";

export function visitStyleBranch(node: ast.Node, path: StylePath, visit: VisitStyle): boolean {
  if (ast.isArrowFunction(node) || ast.isFunctionDeclaration(node) || ast.isFunctionExpression(node)) {
    const { body } = node;
    if (!body) {
      path.facts.unresolved.add(node.getText());
      return true;
    }
    const bindings = path.rootFunction ? rootStyleBindings(node, path.bindings, path.lookup) : path.bindings;
    const branch = { ...path, bindings, rootFunction: false };
    if (!ast.isBlock(body)) visit(body, branch);
    else {
      const returns = (child: ast.Node): void => {
        if (ast.isFunctionLikeDeclaration(child)) return;
        if (ast.isReturnStatement(child) && child.expression) visit(child.expression, branch);
        else child.forEachChild(returns);
      };
      body.forEachChild(returns);
    }
    return true;
  }
  if (ast.isConditionalExpression(node)) {
    const branch = { ...path, rootFunction: false };
    visit(node.whenTrue, branch);
    visit(node.whenFalse, branch);
    return true;
  }
  if (ast.isTemplateExpression(node)) {
    for (const span of node.templateSpans) visit(span.expression, path);
    // Raw CSS is outside the object-property walk even when an interpolation is known.
    path.facts.unresolved.add(node.getText());
    return true;
  }
  if (ast.isParenthesizedExpression(node) || ast.isAsExpression(node) || ast.isSatisfiesExpression(node)) {
    visit(node.expression, path);
    return true;
  }
  return false;
}
