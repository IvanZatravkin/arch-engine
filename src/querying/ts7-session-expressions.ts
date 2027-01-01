/** Purpose: Retain call literals and object map entries from the captured review syntax. */
import * as astNs from "typescript7/ast";
import type { CallExpression, NewExpression, Node, VariableDeclaration } from "typescript7/ast";
import { isNumberLiteralType, isStringLiteralType } from "typescript7/sync";

import type { CallLiteralFact, DeclarationRef, ObjectMapFact, SymbolDeclarationRef } from "./source-tree-facts";
import { resolvedTarget, type SiteResolution } from "./ts7-evidence/origins";
import type { QuerySession } from "./ts7-session";
import { isChecked } from "./ts7-session-syntax";

const {
  SyntaxKind, isAsExpression, isCallExpression, isComputedPropertyName, isIdentifier,
  isNewExpression, isNoSubstitutionTemplateLiteral, isNonNullExpression, isNumericLiteral,
  isObjectLiteralExpression, isParenthesizedExpression, isPropertyAssignment,
  isSatisfiesExpression, isShorthandPropertyAssignment, isSpreadAssignment,
  isSpreadElement, isStringLiteral, isTypeAssertion,
} = astNs;
const { ImportKeyword } = SyntaxKind;

const operand = (node: Node): Node =>
  isParenthesizedExpression(node) || isAsExpression(node) || isTypeAssertion(node) ||
  isNonNullExpression(node) || isSatisfiesExpression(node) ? operand(node.expression) : node;

const propertyName = (name: Node) => isIdentifier(name) || isStringLiteral(name) ? name.text : undefined;

export const callLiteralsOf = (
  session: QuerySession, calls: readonly (CallExpression | NewExpression)[],
  owners: ReadonlyMap<Node, SymbolDeclarationRef>, ends = false,
  position: (node: Node) => CallLiteralFact["location"] = session.positionOf,
): CallLiteralFact[] => {
  const facts: CallLiteralFact[] = [];
  const location = (node: Node) => {
    const { line, column, endLine, endColumn } = position(node);
    return { line, column, ...(ends ? { endLine, endColumn } : {}) };
  };
  for (const call of calls) {
    if (!call.arguments?.length || call.expression.kind === ImportKeyword) continue;
    let scope = call.parent;
    while (scope && !owners.has(scope)) scope = scope.parent;
    const owner = owners.get(scope);
    if (!owner) throw new Error("Missing call literal owner.");
    const callLocation = location(call);
    const callee = operand(call.expression).getText();
    const add = (literal: Node, argument: number, property?: string) => {
      if (!isStringLiteral(literal) && !isNoSubstitutionTemplateLiteral(literal)) return;
      facts.push({
        filePath: owner.filePath, owner, callKind: isNewExpression(call) ? "construct" : "call",
        callLocation, callee, argument, ...(property === undefined ? {} : { property }),
        value: literal.text, location: location(literal),
      });
    };
    for (const [index, argument] of call.arguments.entries()) {
      if (isSpreadElement(argument)) break;
      if (!isObjectLiteralExpression(argument)) {
        add(argument, index);
        continue;
      }
      for (const [p, property] of argument.properties.entries()) {
        if (!isPropertyAssignment(property)) continue;
        const name = propertyName(property.name);
        if (name === undefined || argument.properties.slice(p + 1).some((later) =>
          isSpreadAssignment(later) || isComputedPropertyName(later.name) ||
          propertyName(later.name) === name)) continue;
        add(property.initializer, index, name);
      }
    }
  }
  return facts;
};

const literalValues = (session: QuerySession, nodes: Node[]) => {
  const values = new Map<Node, string | number>();
  const inferred = nodes.filter((node) => {
    if (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) values.set(node, node.text);
    else if (isNumericLiteral(node)) values.set(node, Number(node.text));
    else return isChecked(session, node.getSourceFile());
    return false;
  });
  for (const [i, type] of session.types(inferred).entries()) {
    if (isStringLiteralType(type) || isNumberLiteralType(type)) values.set(inferred[i]!, type.value);
  }
  return values;
};

const mapCandidate = (variable: VariableDeclaration) => {
  const freezes: Node[] = [];
  let value = variable.initializer;
  while (value) {
    if (isAsExpression(value) || isSatisfiesExpression(value) || isParenthesizedExpression(value)) {
      value = value.expression;
    } else if (isCallExpression(value) && value.expression.getText() === "Object.freeze" && value.arguments.length === 1) {
      freezes.push(value);
      value = value.arguments[0];
    } else break;
  }
  return value && isObjectLiteralExpression(value) ? [{ variable, freezes, literal: value }] : [];
};

export const objectMapNodes = (variables: readonly VariableDeclaration[]) => {
  const entryNodes = new Set<Node>();
  const freezeCalls = new Set<Node>();
  for (const { freezes, literal } of variables.flatMap(mapCandidate)) {
    for (const freeze of freezes) freezeCalls.add(freeze);
    for (const property of literal.properties) {
      if (isShorthandPropertyAssignment(property)) entryNodes.add(property);
      else if (isPropertyAssignment(property)) entryNodes.add(property.initializer);
    }
  }
  return { entryNodes, freezeCalls };
};

export const objectMapsOf = (
  session: QuerySession, variables: readonly VariableDeclaration[], resolution: SiteResolution,
  describe: (node: VariableDeclaration) => Omit<ObjectMapFact, "entries"> | undefined,
  reference: (node: Node) => DeclarationRef | undefined,
  position: (node: Node) => { line: number; column: number },
): ObjectMapFact[] => {
  const maps = variables.flatMap(mapCandidate);
  const literals: Node[] = [];
  for (const { literal } of maps) {
    for (const property of literal.properties) {
      if (isShorthandPropertyAssignment(property)) {
        literals.push(property.name);
      } else if (isPropertyAssignment(property)) {
        literals.push(property.initializer);
        if (isComputedPropertyName(property.name)) literals.push(property.name.expression);
      }
    }
  }
  const values = literalValues(session, literals);
  const fromLibrary = (call: Node) => {
    const site = resolution.sitesByNode.get(call);
    const symbol = site && resolution.answers.targets.get(site);
    if (!site || !symbol || resolution.answers.incomplete.has(site)) return false;
    const declarations = resolution.answers.declarations(symbol);
    return declarations.length > 0 && declarations.every((target) => session.isLibrary(target.getSourceFile()));
  };
  return maps.flatMap(({ literal, variable, freezes }) => {
    if (!freezes.every(fromLibrary)) return [];
    const ref = describe(variable);
    if (!ref) return [];
    const entries = literal.properties.map((property) => {
      const { line, column } = position(property);
      if (!isPropertyAssignment(property) && !isShorthandPropertyAssignment(property)) {
        return { key: property.getText(), line, column, target: undefined };
      }
      const { name } = property;
      const computed = isComputedPropertyName(name);
      const key = computed ? values.get(name.expression)
        : isNumericLiteral(name) ? Number(name.text) : propertyName(name) ?? name.getText();
      const shorthand = isShorthandPropertyAssignment(property);
      if (key === undefined || (!shorthand && !computed && key === "__proto__")) {
        return { key: name.getText(), line, column, target: undefined };
      }
      const value = values.get(shorthand ? name : property.initializer);
      const declaration = resolvedTarget(shorthand ? property : property.initializer, resolution);
      const target = declaration && reference(declaration);
      return {
        key: String(key), line, column, target,
        ...(value === undefined ? {} : { value }),
      };
    });
    return [{ entries, ...ref }];
  });
};
