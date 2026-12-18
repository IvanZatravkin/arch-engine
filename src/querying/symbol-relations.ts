/** Purpose: Read declaration-to-declaration relations from selected TypeScript syntax. */
import path from "node:path";

import { Node, SyntaxKind, ts, type SourceFile } from "ts-morph";

import { projectResolutionHost } from "./source-resolution";
import { declarationKind, declarationName, locationOf, memberName, qualifiedNameOf } from "./source-module-ast";
import { projectPath, resolvedSymbol } from "./symbols";

import type { SymbolDeclarationRef, SymbolRelationFact, SymbolRelationKind } from "./index";

const localBindingName = (node: Node): string | undefined =>
  Node.isPropertyAssignment(node) || Node.isParameterDeclaration(node) ||
  Node.isBindingElement(node) || Node.isTypeParameterDeclaration(node) ? node.getName() : undefined;

const isIntrinsicJsxTag = (node: Node): boolean => Node.isIdentifier(node) && /^[a-z]/u.test(node.getText());

export const operandOf = (node: Node): Node => {
  if (Node.isParenthesizedExpression(node) || Node.isAsExpression(node) ||
    Node.isTypeAssertion(node) || Node.isNonNullExpression(node) || Node.isSatisfiesExpression(node)) {
    return operandOf(node.getExpression());
  }
  return node;
};

export const literalKey = (node: Node) => {
  if (!Node.isElementAccessExpression(node)) return undefined;
  const argument = node.getArgumentExpression();
  return Node.isStringLiteral(argument) || Node.isNumericLiteral(argument) ? argument : undefined;
};

export const isReference = (node: Node): boolean => {
  if (Node.isPropertyAccessExpression(node) || Node.isQualifiedName(node) ||
    Node.isShorthandPropertyAssignment(node)) return true;
  if (Node.isElementAccessExpression(node)) return literalKey(node) !== undefined;
  if (!Node.isIdentifier(node)) return false;

  const { compilerNode: identifier } = node;
  const parent = identifier.parent;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isImportClause(parent) ||
    ts.isNamespaceImport(parent) || ts.isNamespaceExport(parent) || ts.isImportEqualsDeclaration(parent) ||
    ts.isJsxAttribute(parent) || ts.isJsxNamespacedName(parent) || ts.isMetaProperty(parent) ||
    ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) return false;
  if (ts.isQualifiedName(parent) && parent.right === identifier) return false;
  if (ts.isBindingElement(parent) && parent.propertyName === identifier) return false;
  return !("name" in parent && parent.name === identifier);
};

/** The canonical ownership walk shared by legacy relations and rich review observations. */
export const walkSymbolNodes = <T>(
  file: SourceFile,
  initialOwner: T,
  ownerFor: (node: Node) => T | undefined,
  visit: (node: Node, owner: T) => void,
): void => {
  const walk = (node: Node, enclosing: T): void => {
    if (Node.isJsxClosingElement(node)) return;
    const owner = ownerFor(node) ?? enclosing;
    visit(node, owner);
    node.forEachChild((child) => walk(child, owner));
  };
  walk(file, ownerFor(file) ?? initialOwner);
};

const externalPathOf = (declaration: Node, relative: string, program: ts.Program): string | null | undefined => {
  const file = declaration.getSourceFile();
  const absolute = file.getFilePath();
  const parts = absolute.replaceAll("\\", "/").split("/");
  const installedAt = parts.lastIndexOf("node_modules");
  if (installedAt >= 0) return parts.slice(installedAt + 1).join("/");
  if (program.isSourceFileDefaultLibrary(file.compilerNode)) return `typescript/lib/${path.basename(absolute)}`;

  const externalLibrary = program.isSourceFileFromExternalLibrary(file.compilerNode);
  if (externalLibrary) {
    const host = projectResolutionHost(declaration.getProject());
    const manifest = ts.findConfigFile(path.dirname(absolute), (candidate) => host.fileExists(candidate), "package.json");
    if (manifest !== undefined) {
      const name: unknown = ts.readConfigFile(manifest, (candidate) => host.readFile?.(candidate)).config?.name;
      if (typeof name === "string" && name.length > 0) {
        return `${name}/${projectPath(file, path.dirname(manifest))}`;
      }
    }
  }
  const ambient = declaration.getFirstAncestor((ancestor) =>
    Node.isModuleDeclaration(ancestor) && Node.isStringLiteral(ancestor.getNameNode()));
  if (Node.isModuleDeclaration(ambient)) {
    const moduleName = ambient.getNameNode().asKindOrThrow(SyntaxKind.StringLiteral).getLiteralValue();
    if (!moduleName.startsWith(".") && !path.isAbsolute(moduleName)) {
      const declarationPath = relative.startsWith("../") || path.isAbsolute(relative) ? path.basename(absolute) : relative;
      return `${moduleName}/${declarationPath}`;
    }
  }
  return externalLibrary ? null : undefined;
};

export const collectSymbolRelations = (
  sourceFiles: Iterable<SourceFile>,
  rootDirectory: string,
  owners: ReadonlyMap<Node, SymbolDeclarationRef>,
  ends = false,
): SymbolRelationFact[] => {
  const relations: SymbolRelationFact[] = [];
  type ResolvedTarget = { readonly target: SymbolDeclarationRef; readonly external?: true };
  const refs = new Map<Node, ResolvedTarget | undefined>();
  const refOf = (node: Node, program: ts.Program): ResolvedTarget | undefined => {
    if (refs.has(node)) return refs.get(node);
    const member = memberName(node);
    const name = member ?? declarationName(node) ?? localBindingName(node);
    if (name === undefined) return undefined;
    const kind = member === undefined ? declarationKind(node) : "member";
    const qualifiedName = qualifiedNameOf(node, name);
    const filePath = projectPath(node.getSourceFile(), rootDirectory);
    const externalPath = externalPathOf(node, filePath, program);
    const target = {
      filePath: externalPath ?? filePath,
      ...(kind === undefined ? {} : { kind }),
      name,
      ...(qualifiedName === undefined ? {} : { qualifiedName }),
      ...locationOf(node, ends),
    };
    const resolved: ResolvedTarget | undefined = externalPath === null ? undefined
      : externalPath === undefined ? { target } : { target, external: true };
    refs.set(node, resolved);
    return resolved;
  };

  for (const file of sourceFiles) {
    const { compilerObject: program } = file.getProject().getProgram();
    const programOwnsFile = program.getSourceFile(file.getFilePath()) === file.compilerNode;
    const checker = file.getProject().getTypeChecker();
    const filePath = projectPath(file, rootDirectory);
    const callees = new Set<Node>();

    const observe = (ownerRef: SymbolDeclarationRef, site: Node, operand: Node, kind: SymbolRelationKind) => {
      const evidence = { filePath, ...locationOf(site, ends) };
      const symbolNode = Node.isElementAccessExpression(operand) ? literalKey(operand) : operand;
      const symbol = programOwnsFile ? resolvedSymbol(Node.isShorthandPropertyAssignment(operand)
        ? operand.getValueSymbol() : symbolNode?.getSymbol()) : undefined;
      const value = symbol?.getValueDeclaration();
      let target = value === undefined ? undefined : refOf(value, program);
      if (target === undefined) {
        for (const declaration of symbol?.getDeclarations() ?? []) {
          target = refOf(declaration, program);
          if (target !== undefined) break;
        }
      }
      if (target === undefined && programOwnsFile && (Node.isCallExpression(site) || Node.isNewExpression(site))) {
        const declaration = checker.getResolvedSignature(site)?.getDeclaration();
        if (declaration !== undefined) target = refOf(declaration, program);
      }
      relations.push({
        source: ownerRef, kind, evidence,
        ...(ends ? { operandText: operand.getText() } : {}),
        ...(target ?? { targetText: operand.getText() }),
      });
    };

    const fileOwner = owners.get(file);
    if (fileOwner === undefined) throw new Error(`Missing symbol relation owner for ${filePath}`);
    walkSymbolNodes(file, fileOwner, (node) => owners.get(node), (node, owner) => {
      if (Node.isJsxOpeningElement(node) || Node.isJsxSelfClosingElement(node)) {
        const tag = node.getTagNameNode();
        if (!isIntrinsicJsxTag(tag)) observe(owner, node, tag, "jsx");
      }
      if (Node.isCallExpression(node) || Node.isNewExpression(node)) {
        const operand = operandOf(node.getExpression());
        callees.add(operand);
        if (operand.getKind() !== SyntaxKind.ImportKeyword) {
          observe(owner, node, operand, Node.isNewExpression(node) ? "construct" : "call");
        }
      } else if (!callees.has(node) && isReference(node)) {
        const { compilerNode } = node;
        const inType = ts.isPartOfTypeNode(compilerNode) || ts.isTypeQueryNode(compilerNode.parent) ||
          ts.isImportTypeNode(compilerNode.parent);
        observe(owner, node, node, inType ? "type-reference" : "reference");
      }
    });
  }
  return relations;
};
