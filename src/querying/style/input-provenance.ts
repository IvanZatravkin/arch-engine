/** Purpose: Resolve exact styled-callback inputs flowing into one CSS declaration. */
import {
  Node as MorphNode,
  type CallExpression,
  type FunctionDeclaration,
  type FunctionExpression,
  type ArrowFunction,
  type ParameterDeclaration,
} from "ts-morph";

import { declarationsOf, projectPath, resolvedSymbol } from "../symbols";

const wholeStyleProps = "*";

type StyleInputBindings = ReadonlyMap<string, ReadonlySet<string>>;
type Callable = ArrowFunction | FunctionDeclaration | FunctionExpression;

const callableOf = (node: MorphNode): Callable | undefined => {
  if (
    MorphNode.isArrowFunction(node) ||
    MorphNode.isFunctionDeclaration(node) ||
    MorphNode.isFunctionExpression(node)
  )
    return node;
  if (!MorphNode.isVariableDeclaration(node)) return undefined;
  const initializer = node.getInitializer();
  return initializer !== undefined &&
    (MorphNode.isArrowFunction(initializer) || MorphNode.isFunctionExpression(initializer))
    ? initializer
    : undefined;
};

const bindingKey = (node: MorphNode, rootDirectory: string): string | undefined => {
  const declaration = resolvedSymbol(node.getSymbol())?.getDeclarations()[0];
  return declaration === undefined
    ? undefined
    : `${projectPath(declaration.getSourceFile(), rootDirectory)}@${String(declaration.getStart())}`;
};

const addBinding = (
  bindings: Map<string, ReadonlySet<string>>,
  node: MorphNode,
  inputs: ReadonlySet<string>,
  rootDirectory: string,
): void => {
  const key = bindingKey(node, rootDirectory);
  if (key !== undefined && inputs.size > 0) bindings.set(key, inputs);
};

const bindParameter = (
  bindings: Map<string, ReadonlySet<string>>,
  parameter: ParameterDeclaration,
  origins: ReadonlySet<string>,
  rootDirectory: string,
): void => {
  const name = parameter.getNameNode();
  if (MorphNode.isIdentifier(name)) {
    addBinding(bindings, name, origins, rootDirectory);
    return;
  }
  if (!MorphNode.isObjectBindingPattern(name)) return;
  for (const element of name.getElements()) {
    const local = element.getNameNode();
    if (MorphNode.isIdentifier(local)) {
      const property = (element.getPropertyNameNode()?.getText() ?? local.getText()).replace(
        /^['"]|['"]$/gu,
        "",
      );
      addBinding(
        bindings,
        local,
        origins.has(wholeStyleProps) ? new Set([property]) : origins,
        rootDirectory,
      );
    }
  }
};

const identifierOrigins = (
  node: MorphNode,
  bindings: StyleInputBindings,
  rootDirectory: string,
  seen: Set<MorphNode>,
): Set<string> => {
  const bound = bindingKey(node, rootDirectory);
  const direct = bound === undefined ? undefined : bindings.get(bound);
  if (direct !== undefined) return new Set(direct);
  const declaration = declarationsOf(node)[0];
  return MorphNode.isVariableDeclaration(declaration) || MorphNode.isBindingElement(declaration)
    ? originsOf(declaration.getInitializer(), bindings, rootDirectory, seen)
    : new Set();
};

const elementAccessOrigins = (
  node: MorphNode,
  bindings: StyleInputBindings,
  rootDirectory: string,
  seen: Set<MorphNode>,
): Set<string> => {
  if (!MorphNode.isElementAccessExpression(node)) return new Set();
  const base = originsOf(node.getExpression(), bindings, rootDirectory, seen);
  const argument = node.getArgumentExpression();
  if (
    base.has(wholeStyleProps) &&
    argument !== undefined &&
    (MorphNode.isStringLiteral(argument) || MorphNode.isNoSubstitutionTemplateLiteral(argument))
  )
    return new Set([argument.getLiteralText()]);
  const origins = new Set(base);
  for (const origin of originsOf(argument, bindings, rootDirectory, seen)) origins.add(origin);
  return origins;
};

function originsOf(
  node: MorphNode | undefined,
  bindings: StyleInputBindings,
  rootDirectory: string,
  seen = new Set<MorphNode>(),
): Set<string> {
  if (node === undefined || seen.has(node)) return new Set();
  seen.add(node);
  if (MorphNode.isIdentifier(node)) return identifierOrigins(node, bindings, rootDirectory, seen);
  if (MorphNode.isPropertyAccessExpression(node)) {
    const base = originsOf(node.getExpression(), bindings, rootDirectory, seen);
    return base.has(wholeStyleProps) ? new Set([node.getName()]) : base;
  }
  if (MorphNode.isElementAccessExpression(node))
    return elementAccessOrigins(node, bindings, rootDirectory, seen);
  const origins = new Set<string>();
  for (const child of node.getChildren())
    for (const origin of originsOf(child, bindings, rootDirectory, seen)) origins.add(origin);
  return origins;
}

const rootStyleBindings = (
  node: MorphNode,
  inherited: StyleInputBindings,
  rootDirectory: string,
): StyleInputBindings => {
  const callable = callableOf(node);
  if (callable === undefined) return inherited;
  const bindings = new Map(inherited);
  for (const parameter of callable.getParameters())
    bindParameter(bindings, parameter, new Set([wholeStyleProps]), rootDirectory);
  return bindings;
};

const calledStyleBindings = (
  declaration: MorphNode,
  call: CallExpression,
  inherited: StyleInputBindings,
  rootDirectory: string,
): StyleInputBindings => {
  const callable = callableOf(declaration);
  if (callable === undefined) return inherited;
  const bindings = new Map(inherited);
  callable.getParameters().forEach((parameter, index) => {
    const origins = originsOf(call.getArguments()[index], inherited, rootDirectory);
    bindParameter(bindings, parameter, origins, rootDirectory);
  });
  return bindings;
};

const styleInputsOf = (
  node: MorphNode | undefined,
  bindings: StyleInputBindings,
  rootDirectory: string,
): string[] =>
  [...originsOf(node, bindings, rootDirectory)].filter((input) => input !== wholeStyleProps).sort();

const staticPropertyName = (
  node: MorphNode,
  rootDirectory: string,
  seen = new Set<MorphNode>(),
): string | undefined => {
  if (seen.has(node)) return undefined;
  seen.add(node);
  if (MorphNode.isStringLiteral(node) || MorphNode.isNoSubstitutionTemplateLiteral(node))
    return node.getLiteralText();
  if (MorphNode.isTemplateExpression(node)) return node.getText().replace(/^`|`$/gu, "");
  if (!MorphNode.isIdentifier(node)) return undefined;
  const declaration = declarationsOf(node)[0];
  return MorphNode.isVariableDeclaration(declaration) && declaration.getInitializer() !== undefined
    ? staticPropertyName(declaration.getInitializerOrThrow(), rootDirectory, seen)
    : undefined;
};

export {
  calledStyleBindings,
  rootStyleBindings,
  staticPropertyName,
  styleInputsOf,
};
export type { StyleInputBindings };
