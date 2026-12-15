/** Purpose: Collect generic declaration and pass-through facts from one source AST. */
import { Node as MorphNode, SyntaxKind, type Node as MorphNodeType, type SourceFile } from "ts-morph";

import type {
  QueryContext,
  SourceDeclarationFact,
  SourceDeclarationKind,
  SourceModuleAst,
  SymbolDeclarationRef,
} from "./index";

export const declarationKind = (node: MorphNodeType): SourceDeclarationKind | undefined => {
  if (MorphNode.isClassDeclaration(node) || MorphNode.isClassExpression(node)) return "class";
  if (MorphNode.isEnumDeclaration(node)) return "enum";
  if (MorphNode.isFunctionDeclaration(node) || MorphNode.isFunctionExpression(node)) return "function";
  if (MorphNode.isInterfaceDeclaration(node)) return "interface";
  if (MorphNode.isModuleDeclaration(node)) return "namespace";
  if (MorphNode.isTypeAliasDeclaration(node)) return "type";
  if (MorphNode.isVariableDeclaration(node)) return "variable";
  if (
    MorphNode.isConstructorDeclaration(node) ||
    MorphNode.isMethodDeclaration(node) ||
    MorphNode.isMethodSignature(node) ||
    MorphNode.isGetAccessorDeclaration(node) ||
    MorphNode.isSetAccessorDeclaration(node) ||
    MorphNode.isPropertyDeclaration(node) ||
    MorphNode.isPropertySignature(node)
  ) {
    return "member";
  }
  return undefined;
};

export const memberName = (node: MorphNodeType): string | undefined => {
  if (MorphNode.isConstructorDeclaration(node)) return "constructor";
  if (MorphNode.isMethodDeclaration(node) || MorphNode.isMethodSignature(node) ||
    MorphNode.isGetAccessorDeclaration(node) || MorphNode.isSetAccessorDeclaration(node) ||
    MorphNode.isPropertyDeclaration(node) || MorphNode.isPropertySignature(node) ||
    MorphNode.isEnumMember(node)) return node.getName();
  return undefined;
};

export const declarationName = (node: MorphNodeType): string | undefined => {
  if (
    MorphNode.isClassDeclaration(node) ||
    MorphNode.isClassExpression(node) ||
    MorphNode.isEnumDeclaration(node) ||
    MorphNode.isFunctionDeclaration(node) ||
    MorphNode.isFunctionExpression(node) ||
    MorphNode.isInterfaceDeclaration(node) ||
    MorphNode.isModuleDeclaration(node) ||
    MorphNode.isTypeAliasDeclaration(node) ||
    MorphNode.isVariableDeclaration(node)
  ) {
    return node.getName() ?? "default";
  }
  return undefined;
};

/** The end of a node as a 1-based line and the 1-based column after its last character. */
export const endOf = (node: MorphNodeType): Pick<SourceDeclarationFact, "endLine" | "endColumn"> => {
  const { line, character } = node.getSourceFile().compilerNode.getLineAndCharacterOfPosition(node.getEnd());
  return { endColumn: character + 1, endLine: line + 1 };
};

export function locationOf(node: MorphNodeType, ends?: false): Pick<SourceDeclarationFact, "line" | "column">;
export function locationOf(node: MorphNodeType, ends: boolean): Pick<SourceDeclarationFact, "line" | "column" | "endLine" | "endColumn">;
export function locationOf(node: MorphNodeType, ends = false): Pick<SourceDeclarationFact, "line" | "column" | "endLine" | "endColumn"> {
  const lineStart = node.getStartLinePos();
  return {
    column: node.getStart() - lineStart + 1,
    line: node.getStartLineNumber(),
    ...(ends ? endOf(node) : {}),
  };
}

const anonymousScope = (node: MorphNodeType, kind: string): string => {
  const { line, column } = locationOf(node);
  return `<${kind}@${line}:${column}>`;
};

// ts-morph's function-like guard omits FunctionExpression nodes.
const isFunctionLike = (node: MorphNodeType | undefined) =>
  MorphNode.isFunctionExpression(node) || MorphNode.isFunctionLikeDeclaration(node);

const scopeName = (node: MorphNodeType): string | undefined => {
  if (MorphNode.isConstructorDeclaration(node)) return "constructor";
  if (isFunctionLike(node)) {
    const parent = node.getParent();
    if (MorphNode.isVariableDeclaration(parent) && parent.compilerNode.initializer === node.compilerNode) return parent.getName();
    return node.compilerNode.name?.getText() ?? anonymousScope(node, "callback");
  }
  if (MorphNode.isClassDeclaration(node) || MorphNode.isClassExpression(node) || MorphNode.isModuleDeclaration(node) ||
    MorphNode.isInterfaceDeclaration(node) || MorphNode.isEnumDeclaration(node)) {
    return node.getName() ?? anonymousScope(node, "class");
  }
  // Nested type literals, aliases and method signatures own their members, so `X.meta.id` must not collapse into `X.id`.
  if (MorphNode.isPropertySignature(node) || MorphNode.isMethodSignature(node) || MorphNode.isPropertyDeclaration(node) ||
    MorphNode.isTypeAliasDeclaration(node)) {
    return node.getName();
  }
  if (MorphNode.isBlock(node) && !isFunctionLike(node.getParent())) {
    return anonymousScope(node, "block");
  }
  return undefined;
};

// A top-level variable's type annotation owns the members it declares, as `Foo.id` for `const Foo: FC<{ id: string }>`.
// The initializer is not a scope: a function-valued initializer already takes the variable's name in `scopeName`.
const annotationScope = (ancestor: MorphNodeType, node: MorphNodeType): string | undefined => {
  if (!MorphNode.isVariableDeclaration(ancestor)) return undefined;
  const typeNode = ancestor.getTypeNode();
  const statementParent = ancestor.getVariableStatement()?.getParent();
  if (typeNode === undefined || !MorphNode.isIdentifier(ancestor.getNameNode())) return undefined;
  if (!MorphNode.isSourceFile(statementParent) && !MorphNode.isModuleBlock(statementParent)) return undefined;
  return node.getStart() >= typeNode.getStart() && node.getEnd() <= typeNode.getEnd() ? ancestor.getName() : undefined;
};

export const qualifiedNameOf = (node: MorphNodeType, name?: string): string | undefined => {
  if (MorphNode.isSourceFile(node.getParent())) return undefined;
  if (MorphNode.isVariableDeclaration(node) && MorphNode.isSourceFile(node.getVariableStatement()?.getParent())) {
    return undefined;
  }
  const ancestorScopes = node.getAncestors().reverse().map((ancestor) => scopeName(ancestor) ?? annotationScope(ancestor, node));
  return [...ancestorScopes, scopeName(node) ?? name ?? declarationName(node)]
    .filter((part) => part !== undefined).join(".");
};

/** Finds the nearest declaration that lexically owns this declaration node. */
export const declarationOwnerOf = (node: MorphNodeType): MorphNodeType | undefined =>
  node.getAncestors().find((ancestor) =>
    declarationKind(ancestor) !== undefined &&
    (memberName(ancestor) ?? declarationName(ancestor)) !== undefined,
  );

const signatureOf = (node: MorphNodeType): string => {
  let end: MorphNodeType | undefined;
  if (MorphNode.isClassDeclaration(node) || MorphNode.isClassExpression(node)) {
    end = node.getFirstChildByKind(SyntaxKind.OpenBraceToken);
  } else if (isFunctionLike(node)) {
    end = node.getFirstChildByKind(SyntaxKind.Block);
  } else if (MorphNode.isVariableDeclaration(node)) {
    end = node.getFirstChildByKind(SyntaxKind.EqualsToken);
  }
  return end === undefined ? node.getText() : node.getSourceFile().getFullText().slice(node.getStart(), end.getStart()).trimEnd();
};

const directExports = (sourceFile: SourceFile): ReadonlyMap<MorphNodeType, ReadonlySet<string>> => {
  const exported = new Map<MorphNodeType, Set<string>>();
  for (const [name, declarations] of sourceFile.getExportedDeclarations()) {
    for (const declaration of declarations) {
      if (declaration.getSourceFile() !== sourceFile) continue;
      const names = exported.get(declaration) ?? new Set<string>();
      names.add(name);
      exported.set(declaration, names);
    }
  }
  return exported;
};

const topLevelDeclarations = (sourceFile: SourceFile): MorphNodeType[] =>
  sourceFile.getStatements().flatMap((statement): MorphNodeType[] => {
    if (
      MorphNode.isClassDeclaration(statement) ||
      MorphNode.isEnumDeclaration(statement) ||
      MorphNode.isFunctionDeclaration(statement) ||
      MorphNode.isInterfaceDeclaration(statement) ||
      MorphNode.isModuleDeclaration(statement) ||
      MorphNode.isTypeAliasDeclaration(statement)
    ) {
      return [statement];
    }
    return MorphNode.isVariableStatement(statement) ? statement.getDeclarations() : [];
  });

const factFor = (
  filePath: string,
  node: MorphNodeType,
  exportedNames: ReadonlyMap<MorphNodeType, ReadonlySet<string>>,
  includeSignatures: boolean,
  ends: boolean,
  relationOwners?: Map<MorphNodeType, SymbolDeclarationRef>,
): SourceDeclarationFact | undefined => {
  const member = relationOwners === undefined ? undefined : memberName(node);
  const kind = member === undefined ? declarationKind(node) : "member";
  const name = member ?? declarationName(node);
  if (kind === undefined || name === undefined) return undefined;
  const names = exportedNames.get(node);
  const location = locationOf(node, ends);
  const qualifiedName = qualifiedNameOf(node, name);
  const identity = { filePath, kind, name, ...(qualifiedName === undefined ? {} : { qualifiedName }) };
  relationOwners?.set(node, { ...identity, ...location });
  return {
    ...location,
    defaultExport: names?.has("default") ?? false,
    exported: names !== undefined,
    ...identity,
    ...(includeSignatures ? { signature: signatureOf(node) } : {}),
  };
};

const passThroughSource = (sourceFile: SourceFile): boolean =>
  sourceFile.getStatements().length === 0 ||
  sourceFile.getStatements().every(
    (statement) =>
      MorphNode.isExportDeclaration(statement) ||
      MorphNode.isImportDeclaration(statement) ||
      (MorphNode.isExpressionStatement(statement) &&
        MorphNode.isStringLiteral(statement.getExpression())),
  );

export const sourceModuleAst = (
  sourceFile: SourceFile,
  filePath: string,
  { includeDeclarationSignatures = false, includeEndPositions = false, includeNestedDeclarations = false }:
    Pick<QueryContext, "includeDeclarationSignatures" | "includeEndPositions" | "includeNestedDeclarations">,
  relationOwners?: Map<MorphNodeType, SymbolDeclarationRef>,
): SourceModuleAst => {
  const exportedNames = directExports(sourceFile);
  const nodes = topLevelDeclarations(sourceFile);
  if (includeNestedDeclarations) sourceFile.forEachDescendant((node) => {
    if (MorphNode.isClassExpression(node) || MorphNode.isFunctionExpression(node) ||
      ((MorphNode.isClassDeclaration(node) || MorphNode.isFunctionDeclaration(node)) && node.getParent() !== sourceFile)) {
      nodes.push(node);
    }
  });
  if (relationOwners !== undefined) {
    const members = nodes.flatMap((node): MorphNodeType[] =>
      MorphNode.isClassDeclaration(node) || MorphNode.isClassExpression(node) ||
      MorphNode.isInterfaceDeclaration(node) || MorphNode.isEnumDeclaration(node) ? node.getMembers() : []);
    nodes.push(...members);
  }
  const declarations = nodes
    .map((node) => factFor(filePath, node, exportedNames, includeDeclarationSignatures, includeEndPositions, relationOwners))
    .filter((fact): fact is SourceDeclarationFact => fact !== undefined);
  if (relationOwners !== undefined) {
    const owner = { filePath, kind: "module", name: "<module>", line: 1, column: 1 } as const;
    relationOwners.set(sourceFile, owner);
    declarations.push({ ...owner, exported: false, defaultExport: false });
  }
  return {
    declarations,
    exportedDeclarations: declarations.filter(({ exported }) => exported),
    passThrough: passThroughSource(sourceFile),
  };
};
