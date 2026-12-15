/** Purpose: Resolve local bindings that preserve configured call-result provenance. */
import { Node as MorphNode, SyntaxKind, type SourceFile } from "ts-morph";

import { declarationsOf } from "./symbols";

type MemberOrigins = ReadonlyMap<string, ReadonlySet<string>>;
type MutableMemberOrigins = Map<string, Set<string>>;
type ValueBindings = {
  readonly objects: Map<MorphNode, MutableMemberOrigins>;
  readonly values: Map<MorphNode, Set<string>>;
};

const bindingDeclarations = (node: MorphNode): MorphNode[] =>
  [node, ...node.getDescendants()]
    .filter(MorphNode.isIdentifier)
    .flatMap((identifier) => {
      const parent = identifier.getParent();
      return MorphNode.isShorthandPropertyAssignment(parent) && parent.getNameNode() === identifier
        ? parent.getValueSymbol()?.getDeclarations() ?? []
        : declarationsOf(identifier);
    });

const addValues = (target: Set<string>, values: Iterable<string>): boolean => {
  const size = target.size;
  for (const value of values) target.add(value);
  return target.size !== size;
};

const objectOrigins = (
  node: MorphNode,
  bindings: ValueBindings,
  calls: ReadonlyMap<number, MemberOrigins>,
): MemberOrigins => {
  if (
    MorphNode.isAsExpression(node) ||
    MorphNode.isParenthesizedExpression(node) ||
    MorphNode.isSatisfiesExpression(node)
  )
    return objectOrigins(node.getExpression(), bindings, calls);
  if (MorphNode.isCallExpression(node)) return calls.get(node.getStart()) ?? new Map();
  if (!MorphNode.isIdentifier(node)) return new Map();
  for (const key of bindingDeclarations(node)) {
    const found = bindings.objects.get(key);
    if (found !== undefined) return found;
  }
  return new Map();
};

const valueOrigins = (
  node: MorphNode | undefined,
  bindings: ValueBindings,
  calls: ReadonlyMap<number, MemberOrigins>,
): Set<string> => {
  if (node === undefined) return new Set();
  if (MorphNode.isIdentifier(node)) {
    const result = new Set<string>();
    for (const key of bindingDeclarations(node))
      addValues(result, bindings.values.get(key) ?? []);
    return result;
  }
  if (MorphNode.isPropertyAccessExpression(node)) {
    const result = new Set<string>();
    addValues(
      result,
      objectOrigins(node.getExpression(), bindings, calls).get(node.getName()) ?? [],
    );
    return result;
  }
  const result = new Set<string>();
  for (const child of node.getChildren())
    addValues(result, valueOrigins(child, bindings, calls));
  return result;
};

const bindObject = (
  bindings: ValueBindings,
  node: MorphNode,
  origins: MemberOrigins,
): boolean => {
  let changed = false;
  for (const key of bindingDeclarations(node)) {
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
  node: MorphNode,
  origins: ReadonlySet<string>,
): boolean => {
  let changed = false;
  for (const key of bindingDeclarations(node)) {
    const target = bindings.values.get(key) ?? new Set<string>();
    changed = addValues(target, origins) || changed;
    bindings.values.set(key, target);
  }
  return changed;
};

const propagateValueBindings = (
  source: SourceFile,
  bindings: ValueBindings,
  calls: ReadonlyMap<number, MemberOrigins>,
): void => {
  for (let changed = true; changed;) {
    changed = false;
    for (const variable of source.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
      const initializer = variable.getInitializer();
      if (initializer === undefined) continue;
      const name = variable.getNameNode();
      const object = objectOrigins(initializer, bindings, calls);
      if (MorphNode.isIdentifier(name)) {
        if (object.size > 0) changed = bindObject(bindings, name, object) || changed;
        const values = valueOrigins(initializer, bindings, calls);
        if (values.size > 0) changed = bindValue(bindings, name, values) || changed;
      } else if (MorphNode.isObjectBindingPattern(name) || MorphNode.isArrayBindingPattern(name)) {
        const array = MorphNode.isArrayBindingPattern(name);
        name.getElements().forEach((element, index) => {
          if (!MorphNode.isBindingElement(element)) return;
          const target = element.getNameNode();
          if (array && (element.getDotDotDotToken() !== undefined || !MorphNode.isIdentifier(target))) return;
          const member = array ? String(index) : element.getPropertyNameNode()?.getText() ?? element.getName();
          const values = object.get(member);
          if (values !== undefined) changed = bindValue(bindings, target, values) || changed;
        });
      }
    }
  }
};

const objectProperties = (
  node: MorphNode,
  bindings: ValueBindings,
  calls: ReadonlyMap<number, MemberOrigins>,
  seen = new Set<MorphNode>(),
): readonly { readonly name: string; readonly origins: ReadonlySet<string> }[] => {
  if (seen.has(node)) return [];
  seen.add(node);
  if (MorphNode.isIdentifier(node)) {
    const initializer = declarationsOf(node).find(MorphNode.isVariableDeclaration)?.getInitializer();
    return initializer === undefined
      ? []
      : objectProperties(initializer, bindings, calls, seen);
  }
  if (!MorphNode.isObjectLiteralExpression(node)) return [];
  return node.getProperties().flatMap((property) => {
    if (MorphNode.isSpreadAssignment(property))
      return objectProperties(property.getExpression(), bindings, calls, seen);
    if (MorphNode.isShorthandPropertyAssignment(property))
      return [{
        name: property.getName(),
        origins: valueOrigins(property.getNameNode(), bindings, calls),
      }];
    if (!MorphNode.isPropertyAssignment(property)) return [];
    return [{
      name: property.getName().replace(/^['"]|['"]$/gu, ""),
      origins: valueOrigins(property.getInitializer(), bindings, calls),
    }];
  });
};

export { objectProperties, propagateValueBindings, valueOrigins };
export type { MemberOrigins, MutableMemberOrigins, ValueBindings };
