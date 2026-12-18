/** Purpose: Collect depth-one string literals from TypeScript call arguments. */
import { Node, SyntaxKind, type ObjectLiteralElementLike, type SourceFile } from "ts-morph";

import { locationOf } from "./source-module-ast";
import { operandOf, walkSymbolNodes } from "./symbol-relations";
import { projectPath } from "./symbols";

import type { CallLiteralFact, SymbolDeclarationRef } from "./source-tree-facts";

const stringValueOf = (node: Node | undefined): string | undefined =>
  Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node) ? node.getLiteralValue() : undefined;

const propertyNameOf = (node: Node): string | undefined =>
  Node.isIdentifier(node) ? node.getText() : Node.isStringLiteral(node) ? node.getLiteralValue() : undefined;

const nameOfProperty = (property: ObjectLiteralElementLike): string | undefined =>
  Node.isSpreadAssignment(property) ? undefined : propertyNameOf(property.getNameNode());

/** A later spread, computed key or same-named property can replace the value at run time. */
const mayBeOverridden = (name: string, later: readonly ObjectLiteralElementLike[]): boolean =>
  later.some((property) => Node.isSpreadAssignment(property) ||
    Node.isComputedPropertyName(property.getNameNode()) || nameOfProperty(property) === name);

export const collectCallLiterals = (
  sourceFiles: Iterable<SourceFile>,
  rootDirectory: string,
  owners: ReadonlyMap<Node, SymbolDeclarationRef>,
  ends = false,
): CallLiteralFact[] => {
  const facts: CallLiteralFact[] = [];
  for (const file of sourceFiles) {
    const filePath = projectPath(file, rootDirectory);
    const fileOwner = owners.get(file);
    if (fileOwner === undefined) throw new Error(`Missing call literal owner for ${filePath}`);
    walkSymbolNodes(file, fileOwner, (node) => owners.get(node), (node, owner) => {
      if (!Node.isCallExpression(node) && !Node.isNewExpression(node)) return;
      if (Node.isCallExpression(node) && node.getExpression().getKind() === SyntaxKind.ImportKeyword) return;
      const callKind = Node.isNewExpression(node) ? "construct" : "call";
      const callLocation = locationOf(node, ends);
      const callee = operandOf(node.getExpression()).getText();
      const add = (literal: Node, argument: number, property?: string): void => {
        const value = stringValueOf(literal);
        if (value === undefined) return;
        facts.push({
          filePath, owner, callKind, callLocation, callee, argument,
          ...(property === undefined ? {} : { property }), value, location: locationOf(literal, ends),
        });
      };
      for (const [index, argument] of node.getArguments().entries()) {
        // A spread argument shifts every later position.
        if (Node.isSpreadElement(argument)) break;
        if (stringValueOf(argument) !== undefined) {
          add(argument, index);
          continue;
        }
        if (!Node.isObjectLiteralExpression(argument)) continue;
        const properties = argument.getProperties();
        for (const [position, property] of properties.entries()) {
          if (!Node.isPropertyAssignment(property)) continue;
          const name = propertyNameOf(property.getNameNode());
          if (name === undefined || mayBeOverridden(name, properties.slice(position + 1))) continue;
          const initializer = property.getInitializer();
          if (initializer !== undefined) add(initializer, index, name);
        }
      }
    });
  }
  return facts;
};
