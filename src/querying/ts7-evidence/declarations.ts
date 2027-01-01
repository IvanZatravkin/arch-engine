/** Purpose: Index review identities and source syntax during one local preorder traversal. */
import * as astNs from "typescript7/ast";
import type { Node, SourceFile } from "typescript7/ast";
import { hostForSession, type QuerySession } from "../ts7-session";
import type { DeclarationKind, DeclRef } from "../typescript-evidence";

const {
  SyntaxKind, isArrowFunction, isBlock, isClassLikeDeclaration, isConstructorDeclaration,
  isEnumDeclaration, isEnumMember, isFunctionExpression, isFunctionLikeDeclaration,
  isIdentifier, isInterfaceDeclaration, isMethodSignatureDeclaration,
  isModuleBlock, isModuleDeclaration, isPropertyDeclaration, isPropertySignatureDeclaration,
  isSourceFile, isTypeAliasDeclaration, isVariableDeclaration, isVariableDeclarationList,
  isVariableStatement,
} = astNs;
const {
  ClassDeclaration, ClassExpression, Constructor, EnumDeclaration, FunctionDeclaration,
  FunctionExpression, GetAccessor, Identifier, InterfaceDeclaration, JSTypeAliasDeclaration,
  JsxElement, JsxFragment, JsxSelfClosingElement, MethodDeclaration, MethodSignature,
  ModuleDeclaration, PropertyDeclaration, PropertySignature, SetAccessor,
  TypeAliasDeclaration, VariableDeclaration,
} = SyntaxKind;

export function declarationKind(node: Node): DeclarationKind | undefined {
  switch (node.kind) {
    case ClassDeclaration:
    case ClassExpression:
      return "class";
    case EnumDeclaration:
      return "enum";
    case FunctionDeclaration:
    case FunctionExpression:
      return "function";
    case InterfaceDeclaration:
      return "interface";
    case ModuleDeclaration:
      return "namespace";
    case TypeAliasDeclaration:
    case JSTypeAliasDeclaration:
      return "type";
    case MethodDeclaration:
    case MethodSignature:
      return "method";
    case Constructor:
      return "constructor";
    case GetAccessor:
    case SetAccessor:
    case PropertyDeclaration:
    case PropertySignature:
      return "property";
    case VariableDeclaration:
      return (node as astNs.VariableDeclaration).name.kind === Identifier ? "variable" : undefined;
    default:
      return undefined;
  }
}

export const nameNode = (node: Node): Node | undefined =>
  "name" in node ? (node as Node & { name?: Node }).name : undefined;

export const nameOf = (node: Node): string | undefined =>
  isConstructorDeclaration(node) ? "constructor" : nameNode(node)?.getText();

export const functionValue = (node: Node) => {
  if (!isVariableDeclaration(node) && !isPropertyDeclaration(node)) return undefined;
  const value = node.initializer;
  return value && (isArrowFunction(value) || isFunctionExpression(value)) ? value : undefined;
};

export const isCallable = (node: Node) =>
  isFunctionLikeDeclaration(node) || functionValue(node) !== undefined;

export const isTypeOnly = (node: Node) => isInterfaceDeclaration(node) || isTypeAliasDeclaration(node) ||
  isMethodSignatureDeclaration(node) || isPropertySignatureDeclaration(node);

export function topLevel(node: Node): boolean {
  if (isVariableDeclaration(node)) {
    return isVariableDeclarationList(node.parent) && isVariableStatement(node.parent.parent) &&
      isSourceFile(node.parent.parent.parent);
  }
  return isSourceFile(node.parent);
}

export function selected(
  node: Node, includeNested: boolean | undefined, includeSymbols: boolean | undefined,
  owners: ReadonlyMap<Node, unknown>,
): boolean {
  if (isEnumMember(node)) return Boolean(includeSymbols && owners.has(node.parent));
  const kind = declarationKind(node);
  if (!kind) return false;
  if (kind === "constructor" || kind === "method" || kind === "property") {
    return Boolean(includeSymbols && owners.has(node.parent) &&
      (isClassLikeDeclaration(node.parent) || isInterfaceDeclaration(node.parent)));
  }
  return topLevel(node) || Boolean(includeNested && (kind === "function" || kind === "class"));
}

const nativeScope = (node: Node, label: string) => {
  const pos = node.getSourceFile().getLineAndCharacterOfPosition(node.getStart());
  return `<${label}@${pos.line + 1}:${pos.character + 1}>`;
};

function scopeName(node: Node, child: Node, anonymousScope: typeof nativeScope): string | undefined {
  if (isFunctionLikeDeclaration(node)) {
    if (isVariableDeclaration(node.parent) && node.parent.initializer === node) return node.parent.name.getText();
    return nameOf(node) ?? anonymousScope(node, "callback");
  }
  if (isClassLikeDeclaration(node) || isModuleDeclaration(node) ||
    isInterfaceDeclaration(node) || isEnumDeclaration(node)) {
    return nameOf(node) ?? anonymousScope(node, "class");
  }
  if (isPropertySignatureDeclaration(node) || isPropertyDeclaration(node) ||
    isMethodSignatureDeclaration(node) || isTypeAliasDeclaration(node)) return nameOf(node);
  if (isBlock(node) && !isFunctionLikeDeclaration(node.parent)) return anonymousScope(node, "block");
  if (isVariableDeclaration(node) && node.type === child && isIdentifier(node.name) &&
    isVariableDeclarationList(node.parent) && isVariableStatement(node.parent.parent) &&
    (isSourceFile(node.parent.parent.parent) || isModuleBlock(node.parent.parent.parent))) return node.name.text;
  return undefined;
}

export function qualifiedName(node: Node, name: string, anonymousScope = nativeScope): string {
  if (topLevel(node)) return name;
  const scopes = [scopeName(node, node, anonymousScope) ?? name];
  for (let child = node; child.parent && !isSourceFile(child.parent); child = child.parent) {
    const scope = scopeName(child.parent, child, anonymousScope);
    if (scope !== undefined) scopes.push(scope);
  }
  return scopes.reverse().join(".");
}

export interface Index {
  readonly sources: readonly SourceFile[];
  readonly nodes: readonly Node[];
  readonly declarations: ReadonlyMap<Node, DeclRef>;
  readonly jsxOwners: ReadonlySet<Node>;
  readonly declarationAt: (node: unknown) => DeclRef | undefined;
}

const indexes = new WeakMap<object, Map<string, Index>>();

export function collectIndex(session: QuerySession, files: readonly string[]): Index {
  const host = hostForSession(session);
  const cache = indexes.get(host) ?? new Map<string, Index>();
  const key = JSON.stringify(files);
  const prior = cache.get(key);
  if (prior) return prior;
  const nodes: Node[] = [];
  const declarations = new Map<Node, DeclRef>();
  const refs = new WeakMap<object, DeclRef>();
  const jsxOwners = new Set<Node>();
  const sources = files.map((file) => {
    const source = session.sourceFor(file);
    if (source === undefined) throw new Error(`Checked source is not loaded: ${file}`);
    const visit = (node: Node): void => {
      nodes.push(node);
      const kind = declarationKind(node);
      if (kind) {
        const name = nameOf(node) ?? "default";
        const ref = { file, kind, name, qualifiedName: qualifiedName(node, name), start: node.getStart(source) };
        declarations.set(node, ref);
        refs.set(node, ref);
        const identifier = nameNode(node);
        if (identifier) refs.set(identifier, ref);
      }
      const nodeKind = node.kind;
      if (nodeKind === JsxElement || nodeKind === JsxSelfClosingElement || nodeKind === JsxFragment) {
        for (let current = node.parent; current && !isSourceFile(current); current = current.parent) {
          if (declarations.has(current) && isCallable(current)) jsxOwners.add(current);
        }
      }
      node.forEachChild(visit);
    };
    visit(source);
    return source;
  });
  const index: Index = {
    sources, nodes, declarations, jsxOwners,
    declarationAt: (node) => typeof node === "object" && node !== null ? refs.get(node) : undefined,
  };
  cache.set(key, index);
  indexes.set(host, cache);
  return index;
}

export function ownerOf(index: Index, node: Node, scope: "declaration" | "module" | "symbol" = "declaration") {
  for (let current = node.parent; current && !isSourceFile(current); current = current.parent) {
    if (scope === "module" && isTypeAliasDeclaration(current)) continue;
    if (scope !== "declaration" && isVariableDeclaration(current) && !functionValue(current) &&
      (scope === "module" || !topLevel(current))) continue;
    const ref = index.declarations.get(current);
    if (ref) return ref;
  }
  return undefined;
}
