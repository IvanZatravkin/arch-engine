/** Purpose: Associate source declarations and JSX uses with exact declaration occurrences. */
import path from "node:path";

import { Node, SyntaxKind, type Node as MorphNode, type SourceFile } from "ts-morph";

import { declarationName, declarationOwnerOf, memberName, qualifiedNameOf } from "./source-module-ast";
import type { CompilerNode, DeclRef, DeclarationKind } from "./typescript-evidence";

export interface AstDeclaration {
  readonly ref: DeclRef;
  readonly owner?: DeclRef;
  readonly callable?: true;
  readonly component?: true;
  readonly typeOnly?: true;
}

export interface DeclarationAssociations {
  readonly declarations: readonly AstDeclaration[];
  declarationAt(node: unknown): DeclRef | undefined;
}

const kindOf = (node: MorphNode): DeclarationKind | undefined => {
  if (Node.isClassDeclaration(node) || Node.isClassExpression(node)) return "class";
  if (Node.isEnumDeclaration(node)) return "enum";
  if (Node.isFunctionDeclaration(node) || Node.isFunctionExpression(node)) return "function";
  if (Node.isInterfaceDeclaration(node)) return "interface";
  if (Node.isModuleDeclaration(node)) return "namespace";
  if (Node.isTypeAliasDeclaration(node)) return "type";
  if (Node.isMethodDeclaration(node) || Node.isMethodSignature(node)) return "method";
  if (Node.isConstructorDeclaration(node)) return "constructor";
  if (Node.isGetAccessorDeclaration(node) || Node.isSetAccessorDeclaration(node) ||
    Node.isPropertyDeclaration(node) || Node.isPropertySignature(node)) return "property";
  // Binding patterns (`const { a } = obj`) are not named declarations; their names are not identifiers.
  if (Node.isVariableDeclaration(node)) return Node.isIdentifier(node.getNameNode()) ? "variable" : undefined;
  return undefined;
};

const nameOf = (node: MorphNode): string | undefined => {
  if (Node.isConstructorDeclaration(node)) return "constructor";
  return memberName(node) ?? declarationName(node);
};

const sourceDeclarations = (source: SourceFile): MorphNode[] => {
  const declarations: MorphNode[] = [];
  source.forEachDescendant((node) => {
    if (kindOf(node) !== undefined && nameOf(node) !== undefined) declarations.push(node);
  });
  return declarations;
};

const nameNodeOf = (node: MorphNode): CompilerNode | undefined => {
  if (Node.isMethodDeclaration(node) || Node.isMethodSignature(node) || Node.isGetAccessorDeclaration(node) ||
    Node.isSetAccessorDeclaration(node) || Node.isPropertyDeclaration(node) || Node.isPropertySignature(node)) {
    return node.getNameNode().compilerNode;
  }
  if (Node.isClassDeclaration(node) || Node.isClassExpression(node) || Node.isEnumDeclaration(node) ||
    Node.isFunctionDeclaration(node) || Node.isFunctionExpression(node) || Node.isInterfaceDeclaration(node) ||
    Node.isModuleDeclaration(node) || Node.isTypeAliasDeclaration(node) || Node.isVariableDeclaration(node)) {
    return node.getNameNode()?.compilerNode;
  }
  return undefined;
};

const isTypeOnly = (node: MorphNode): boolean =>
  Node.isInterfaceDeclaration(node) ||
  Node.isTypeAliasDeclaration(node) ||
  Node.isMethodSignature(node) ||
  Node.isPropertySignature(node);

const isCallable = (node: MorphNode): boolean => {
  if (isTypeOnly(node)) return false;
  if (Node.isFunctionExpression(node) || Node.isFunctionLikeDeclaration(node)) return true;
  if (Node.isVariableDeclaration(node) || Node.isPropertyDeclaration(node)) {
    const initializer = node.getInitializer();
    return Node.isArrowFunction(initializer) || Node.isFunctionExpression(initializer);
  }
  return false;
};

const containsJsx = (node: MorphNode): boolean => {
  let found = false;
  const visit = (current: MorphNode): void => {
    if (found) return;
    if (Node.isJsxElement(current) || Node.isJsxSelfClosingElement(current) || Node.isJsxFragment(current)) {
      found = true;
      return;
    }
    current.forEachChild(visit);
  };
  node.forEachChild(visit);
  return found;
};

const collectComponentNodes = (sourceFiles: readonly SourceFile[], nodes: readonly MorphNode[]): Set<CompilerNode> => {
  const componentNodes = new Set<CompilerNode>();
  for (const source of sourceFiles) {
    const tags = [
      ...source.getDescendantsOfKind(SyntaxKind.JsxOpeningElement),
      ...source.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
    ];
    for (const tag of tags) {
      const name = Node.isJsxOpeningElement(tag) || Node.isJsxSelfClosingElement(tag)
        ? tag.getTagNameNode() : undefined;
      const symbol = name?.getSymbol();
      const target = symbol?.isAlias() ? (symbol.getAliasedSymbol() ?? symbol) : symbol;
      for (const declaration of target?.getDeclarations() ?? []) componentNodes.add(declaration.compilerNode);
    }
  }
  for (const node of nodes) {
    if (!isCallable(node) || !containsJsx(node)) continue;
    componentNodes.add(node.compilerNode);
    for (const declaration of node.getSymbol()?.getDeclarations() ?? []) {
      if (isCallable(declaration)) componentNodes.add(declaration.compilerNode);
    }
  }
  return componentNodes;
};

/** Builds exact declaration and name-node associations from already loaded Project sources. */
export const collectDeclarationAssociations = (
  sources: Iterable<SourceFile>,
  rootDirectory: string,
): DeclarationAssociations => {
  const sourceFiles = [...sources];
  const nodes = sourceFiles.flatMap(sourceDeclarations);
  const refs = new Map<MorphNode, DeclRef>();
  const byCompilerNode = new Map<CompilerNode, DeclRef>();
  const componentNodes = collectComponentNodes(sourceFiles, nodes);

  const records = nodes.map((node) => {
    const kind = kindOf(node);
    const name = nameOf(node);
    if (kind === undefined || name === undefined) throw new Error("Declaration node lost its identity.");
    const file = path.relative(rootDirectory, node.getSourceFile().getFilePath()).split(path.sep).join("/");
    const ref: DeclRef = {
      file, kind, name, qualifiedName: qualifiedNameOf(node, name) ?? name, start: node.getStart(),
    };
    refs.set(node, ref);
    byCompilerNode.set(node.compilerNode, ref);
    const nameNode = nameNodeOf(node);
    if (nameNode !== undefined) byCompilerNode.set(nameNode, ref);
    const typeOnly = isTypeOnly(node);
    return {
      node,
      record: {
        ref,
        ...(isCallable(node) ? { callable: true as const } : {}),
        ...(!typeOnly && componentNodes.has(node.compilerNode) ? { component: true as const } : {}),
        ...(typeOnly ? { typeOnly: true as const } : {}),
      },
    };
  });
  const declarations = records.map(({ node, record }) => {
    const owner = declarationOwnerOf(node);
    const ownerRef = owner === undefined ? undefined : refs.get(owner);
    return { ...record, ...(ownerRef === undefined ? {} : { owner: ownerRef }) };
  });
  return {
    declarations,
    declarationAt(node) {
      if (Node.isNode(node)) return byCompilerNode.get(node.compilerNode);
      return typeof node === "object" && node !== null ? byCompilerNode.get(node as CompilerNode) : undefined;
    },
  };
};
