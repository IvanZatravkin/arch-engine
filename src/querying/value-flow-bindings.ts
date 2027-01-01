/** Purpose: Resolve local bindings that preserve configured call-result provenance. */
import * as ast from "typescript7/ast";

import type { QuerySession } from "./ts7-session";
import type { CompilerSymbol } from "./ts7-session-semantics";
import { declarationsOf, primeSymbols } from "./ts7-symbols";

type MemberOrigins = ReadonlyMap<string, ReadonlySet<string>>;
type MutableMemberOrigins = Map<string, Set<string>>;
type ValueBindings = {
  readonly declarations: ReadonlyMap<ast.Identifier, readonly ast.Node[]>;
  readonly objects: Map<ast.Node, MutableMemberOrigins>;
  readonly source: ast.SourceFile;
  readonly values: Map<ast.Node, Set<string>>;
};
type SourceNodes = {
  readonly calls: ast.CallExpression[];
  readonly elements: ast.JsxOpeningLikeElement[];
  readonly identifiers: ast.Identifier[];
  readonly properties: (ast.PropertyAssignment | ast.ShorthandPropertyAssignment)[];
  readonly shorthands: ast.ShorthandPropertyAssignment[];
  readonly variables: ast.VariableDeclaration[];
};

const propertyName = (property: ast.PropertyAssignment | ast.ShorthandPropertyAssignment): string =>
  property.name.getText().replace(/^['"]|['"]$/gu, "");

const collectSourceNodes = (source: ast.SourceFile): SourceNodes => {
  const calls: ast.CallExpression[] = [];
  const elements: ast.JsxOpeningLikeElement[] = [];
  const identifiers: ast.Identifier[] = [];
  const properties: (ast.PropertyAssignment | ast.ShorthandPropertyAssignment)[] = [];
  const shorthands: ast.ShorthandPropertyAssignment[] = [];
  const variables: ast.VariableDeclaration[] = [];
  const visit = (node: ast.Node): void => {
    if (ast.isCallExpression(node)) calls.push(node);
    else if (ast.isJsxOpeningLikeElement(node)) elements.push(node);
    else if (ast.isIdentifier(node)) identifiers.push(node);
    else if (ast.isPropertyAssignment(node)) properties.push(node);
    else if (ast.isShorthandPropertyAssignment(node)) {
      properties.push(node);
      shorthands.push(node);
    } else if (ast.isVariableDeclaration(node)) variables.push(node);
    node.forEachChild(visit);
  };
  visit(source);
  return { calls, elements, identifiers, properties, shorthands, variables };
};

const shorthandDeclarations = (
  session: QuerySession,
  shorthands: readonly ast.ShorthandPropertyAssignment[],
): Map<ast.Identifier, readonly ast.Node[]> => {
  const result = new Map<ast.Identifier, readonly ast.Node[]>();
  if (shorthands.length === 0) return result;
  const symbols = session.shorthands(shorthands);
  const present = [...new Set(symbols.filter((symbol): symbol is CompilerSymbol => symbol !== undefined))];
  if (present.length === 0) return result;
  const groups = session.symbolDeclarations(present);
  const values = session.valueDeclarations(present);
  const resolved = new Map<CompilerSymbol, readonly ast.Node[]>();
  for (const [index, symbol] of present.entries()) {
    const nodes = groups[index]!;
    if (!nodes.every((node): node is ast.Node => node !== undefined)) continue;
    if (symbol.valueDeclaration && !values[index]) continue;
    resolved.set(symbol, nodes);
  }
  shorthands.forEach((property, index) => {
    const symbol = symbols[index];
    if (symbol && ast.isIdentifier(property.name))
      result.set(property.name, resolved.get(symbol) ?? []);
  });
  return result;
};

const createValueBindings = (
  session: QuerySession,
  source: ast.SourceFile,
  identifiers: readonly ast.Identifier[],
  shorthands: readonly ast.ShorthandPropertyAssignment[],
): ValueBindings => {
  const declarations = shorthandDeclarations(session, shorthands);
  const shorthandNames = new Set(shorthands.map(({ name }) => name));
  const regular = identifiers.filter((identifier) => !shorthandNames.has(identifier));
  if (regular.length > 0) primeSymbols(session, regular);
  for (const identifier of regular)
    declarations.set(identifier, declarationsOf(session, identifier));
  return { declarations, objects: new Map(), source, values: new Map() };
};

const bindingDeclarations = (bindings: ValueBindings, node: ast.Node): ast.Node[] => {
  const result: ast.Node[] = [];
  const visit = (current: ast.Node): void => {
    if (ast.isIdentifier(current)) result.push(...(bindings.declarations.get(current) ?? []));
    current.forEachChild(visit);
  };
  visit(node);
  return result;
};

const addValues = (target: Set<string>, values: Iterable<string>): boolean => {
  const size = target.size;
  for (const value of values) target.add(value);
  return target.size !== size;
};

const objectOrigins = (
  node: ast.Node,
  bindings: ValueBindings,
  calls: ReadonlyMap<number, MemberOrigins>,
): MemberOrigins => {
  if (
    ast.isAsExpression(node) ||
    ast.isParenthesizedExpression(node) ||
    ast.isSatisfiesExpression(node)
  )
    return objectOrigins(node.expression, bindings, calls);
  if (ast.isCallExpression(node)) return calls.get(node.getStart(bindings.source)) ?? new Map();
  if (!ast.isIdentifier(node)) return new Map();
  for (const key of bindingDeclarations(bindings, node)) {
    const found = bindings.objects.get(key);
    if (found !== undefined) return found;
  }
  return new Map();
};

const valueOrigins = (
  node: ast.Node | undefined,
  bindings: ValueBindings,
  calls: ReadonlyMap<number, MemberOrigins>,
): Set<string> => {
  if (node === undefined) return new Set();
  if (ast.isIdentifier(node)) {
    const result = new Set<string>();
    for (const key of bindingDeclarations(bindings, node))
      addValues(result, bindings.values.get(key) ?? []);
    return result;
  }
  if (ast.isPropertyAccessExpression(node)) {
    const result = new Set<string>();
    addValues(
      result,
      objectOrigins(node.expression, bindings, calls).get(node.name.getText()) ?? [],
    );
    return result;
  }
  const result = new Set<string>();
  node.forEachChild((child) => {
    addValues(result, valueOrigins(child, bindings, calls));
  });
  return result;
};

const bindObject = (
  bindings: ValueBindings,
  node: ast.Node,
  origins: MemberOrigins,
): boolean => {
  let changed = false;
  for (const key of bindingDeclarations(bindings, node)) {
    const target = bindings.objects.get(key) ?? new Map<string, Set<string>>();
    for (const [member, values] of origins) {
      const memberOrigins = target.get(member) ?? new Set<string>();
      changed = addValues(memberOrigins, values) || changed;
      target.set(member, memberOrigins);
    }
    bindings.objects.set(key, target);
  }
  return changed;
};

const bindValue = (
  bindings: ValueBindings,
  node: ast.Node,
  origins: ReadonlySet<string>,
): boolean => {
  let changed = false;
  for (const key of bindingDeclarations(bindings, node)) {
    const target = bindings.values.get(key) ?? new Set<string>();
    changed = addValues(target, origins) || changed;
    bindings.values.set(key, target);
  }
  return changed;
};

const propagateValueBindings = (
  variables: readonly ast.VariableDeclaration[],
  bindings: ValueBindings,
  calls: ReadonlyMap<number, MemberOrigins>,
): void => {
  for (let changed = true; changed;) {
    changed = false;
    for (const variable of variables) {
      const initializer = variable.initializer;
      if (initializer === undefined) continue;
      const name = variable.name;
      const object = objectOrigins(initializer, bindings, calls);
      if (ast.isIdentifier(name)) {
        if (object.size > 0) changed = bindObject(bindings, name, object) || changed;
        const values = valueOrigins(initializer, bindings, calls);
        if (values.size > 0) changed = bindValue(bindings, name, values) || changed;
      } else if (ast.isObjectBindingPattern(name) || ast.isArrayBindingPattern(name)) {
        const array = ast.isArrayBindingPattern(name);
        name.elements.forEach((element, index) => {
          if (!ast.isBindingElement(element)) return;
          const target = element.name;
          if (!target) return;
          if (array && (element.dotDotDotToken !== undefined || !ast.isIdentifier(target))) return;
          const member = array ? String(index) : element.propertyName?.getText() ?? target.getText();
          const values = object.get(member);
          if (values !== undefined) changed = bindValue(bindings, target, values) || changed;
        });
      }
    }
  }
};

const objectProperties = (
  node: ast.Node,
  bindings: ValueBindings,
  calls: ReadonlyMap<number, MemberOrigins>,
  seen = new Set<ast.Node>(),
): readonly { readonly name: string; readonly origins: ReadonlySet<string> }[] => {
  if (seen.has(node)) return [];
  seen.add(node);
  if (ast.isIdentifier(node)) {
    const initializer = bindings.declarations.get(node)?.find(ast.isVariableDeclaration)?.initializer;
    return initializer === undefined
      ? []
      : objectProperties(initializer, bindings, calls, seen);
  }
  if (!ast.isObjectLiteralExpression(node)) return [];
  return node.properties.flatMap((property) => {
    if (ast.isSpreadAssignment(property))
      return objectProperties(property.expression, bindings, calls, seen);
    if (ast.isShorthandPropertyAssignment(property))
      return [{
        name: propertyName(property),
        origins: valueOrigins(property.name, bindings, calls),
      }];
    if (!ast.isPropertyAssignment(property)) return [];
    return [{
      name: propertyName(property),
      origins: valueOrigins(property.initializer, bindings, calls),
    }];
  });
};

export {
  collectSourceNodes,
  createValueBindings,
  objectProperties,
  propagateValueBindings,
  propertyName,
  valueOrigins,
};
export type { MemberOrigins, MutableMemberOrigins, SourceNodes, ValueBindings };
