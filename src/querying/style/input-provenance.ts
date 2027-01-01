/** Purpose: Resolve exact styled-callback inputs flowing into one CSS declaration. */
import * as ast from "typescript7/ast";
import type { CallExpression, FunctionDeclaration, FunctionExpression, ArrowFunction, ParameterDeclaration } from "typescript7/ast";
import type { StyleBindings } from "./bindings";

const wholeStyleProps = "*";

type StyleInputBindings = ReadonlyMap<ast.Node, ReadonlySet<string>>;
type Callable = ArrowFunction | FunctionDeclaration | FunctionExpression;

const callableOf = (node: ast.Node): Callable | undefined => {
  if (
    ast.isArrowFunction(node) ||
    ast.isFunctionDeclaration(node) ||
    ast.isFunctionExpression(node)
  )
    return node;
  if (!ast.isVariableDeclaration(node)) return undefined;
  const initializer = node.initializer;
  return initializer !== undefined &&
    (ast.isArrowFunction(initializer) || ast.isFunctionExpression(initializer))
    ? initializer
    : undefined;
};

const addBinding = (
  bindings: Map<ast.Node, ReadonlySet<string>>,
  node: ast.Node,
  inputs: ReadonlySet<string>,
  lookup: StyleBindings,
): void => {
  const key = lookup.declarations(node)[0];
  if (key !== undefined && inputs.size > 0) bindings.set(key, inputs);
};

const bindParameter = (
  bindings: Map<ast.Node, ReadonlySet<string>>,
  parameter: ParameterDeclaration,
  origins: ReadonlySet<string>,
  lookup: StyleBindings,
): void => {
  const name = parameter.name;
  if (ast.isIdentifier(name)) {
    addBinding(bindings, name, origins, lookup);
    return;
  }
  if (!ast.isObjectBindingPattern(name)) return;
  for (const element of name.elements) {
    const local = element.name;
    if (local && ast.isIdentifier(local)) {
      const property = (element.propertyName?.getText() ?? local.getText()).replace(
        /^['"]|['"]$/gu,
        "",
      );
      addBinding(
        bindings,
        local,
        origins.has(wholeStyleProps) ? new Set([property]) : origins,
        lookup,
      );
    }
  }
};

const identifierOrigins = (
  node: ast.Node,
  bindings: StyleInputBindings,
  lookup: StyleBindings,
  seen: Set<ast.Node>,
): Set<string> => {
  const bound = lookup.declarations(node)[0];
  const direct = bound === undefined ? undefined : bindings.get(bound);
  if (direct !== undefined) return new Set(direct);
  return bound && (ast.isVariableDeclaration(bound) || ast.isBindingElement(bound))
    ? originsOf(bound.initializer, bindings, lookup, seen)
    : new Set();
};

const elementAccessOrigins = (
  node: ast.Node,
  bindings: StyleInputBindings,
  lookup: StyleBindings,
  seen: Set<ast.Node>,
): Set<string> => {
  if (!ast.isElementAccessExpression(node)) return new Set();
  const base = originsOf(node.expression, bindings, lookup, seen);
  const argument = node.argumentExpression;
  if (
    base.has(wholeStyleProps) &&
    argument !== undefined &&
    (ast.isStringLiteral(argument) || ast.isNoSubstitutionTemplateLiteral(argument))
  )
    return new Set([argument.text]);
  const origins = new Set(base);
  for (const origin of originsOf(argument, bindings, lookup, seen)) origins.add(origin);
  return origins;
};

function originsOf(
  node: ast.Node | undefined,
  bindings: StyleInputBindings,
  lookup: StyleBindings,
  seen = new Set<ast.Node>(),
): Set<string> {
  if (node === undefined || seen.has(node)) return new Set();
  seen.add(node);
  if (ast.isIdentifier(node)) return identifierOrigins(node, bindings, lookup, seen);
  if (ast.isPropertyAccessExpression(node)) {
    const base = originsOf(node.expression, bindings, lookup, seen);
    return base.has(wholeStyleProps) ? new Set([node.name.text]) : base;
  }
  if (ast.isElementAccessExpression(node))
    return elementAccessOrigins(node, bindings, lookup, seen);
  const origins = new Set<string>();
  node.forEachChild((child) => {
    for (const origin of originsOf(child, bindings, lookup, seen)) origins.add(origin);
  });
  return origins;
}

const rootStyleBindings = (
  node: ast.Node,
  inherited: StyleInputBindings,
  lookup: StyleBindings,
): StyleInputBindings => {
  const callable = callableOf(node);
  if (callable === undefined) return inherited;
  const bindings = new Map(inherited);
  for (const parameter of callable.parameters)
    bindParameter(bindings, parameter, new Set([wholeStyleProps]), lookup);
  return bindings;
};

const calledStyleBindings = (
  declaration: ast.Node,
  call: CallExpression,
  inherited: StyleInputBindings,
  lookup: StyleBindings,
): StyleInputBindings => {
  const callable = callableOf(declaration);
  if (callable === undefined) return inherited;
  const bindings = new Map(inherited);
  callable.parameters.forEach((parameter, index) => {
    const origins = originsOf(call.arguments[index], inherited, lookup);
    bindParameter(bindings, parameter, origins, lookup);
  });
  return bindings;
};

const styleInputsOf = (
  node: ast.Node | undefined,
  bindings: StyleInputBindings,
  lookup: StyleBindings,
): string[] =>
  [...originsOf(node, bindings, lookup)].filter((input) => input !== wholeStyleProps).sort();

const staticPropertyName = (
  node: ast.Node,
  lookup: StyleBindings,
  seen = new Set<ast.Node>(),
): string | undefined => {
  if (seen.has(node)) return undefined;
  seen.add(node);
  if (ast.isStringLiteral(node) || ast.isNoSubstitutionTemplateLiteral(node))
    return node.text;
  if (ast.isTemplateExpression(node)) return node.getText().replace(/^`|`$/gu, "");
  if (!ast.isIdentifier(node)) return undefined;
  const declaration = lookup.declarations(node)[0];
  return declaration && ast.isVariableDeclaration(declaration) && declaration.initializer !== undefined
    ? staticPropertyName(declaration.initializer, lookup, seen)
    : undefined;
};

export {
  calledStyleBindings,
  rootStyleBindings,
  staticPropertyName,
  styleInputsOf,
};
export type { StyleInputBindings };
