/** Purpose: Collect serializable TypeScript symbol sites from one selected AST walk. */
import { isBuiltin } from "node:module";

import { Node, SyntaxKind, ts, type SourceFile, type Symbol as MorphSymbol } from "ts-morph";

import { requireIsShadowed } from "./require-binding";
import { isReference, literalKey, operandOf, walkSymbolNodes } from "./symbol-relations";
import { projectPath, resolvedSymbol } from "./symbols";
import { packageNameOf } from "./workspace-resolution";

import type { DeclRef, Span, SymbolObservation } from "./typescript-evidence";

type Route = NonNullable<SymbolObservation["route"]>;

export type ObservedSymbol = SymbolObservation & {
  readonly requireIsShadowed?: true;
};

export interface SymbolObservationOptions {
  readonly rootDirectory: string;
  readonly declarationFor: (node: Node) => DeclRef | undefined;
  readonly print: (node: Node) => string;
  readonly fingerprint: (text: string) => string;
  readonly routeFor?: (operand: Node, target: Node | undefined) => Route | undefined;
}

const spanOf = (node: Node, file: string): Span => {
  const start = node.getStart();
  const end = node.getEnd();
  const source = node.getSourceFile().compilerNode;
  const startPosition = source.getLineAndCharacterOfPosition(start);
  const endPosition = source.getLineAndCharacterOfPosition(end);
  return {
    file, start, end, line: startPosition.line + 1, column: startPosition.character + 1,
    endLine: endPosition.line + 1, endColumn: endPosition.character + 1,
  };
};

const inType = (node: Node): boolean => {
  const compilerNode = node.compilerNode;
  return ts.isPartOfTypeNode(compilerNode) || ts.isTypeQueryNode(compilerNode.parent) ||
    ts.isImportTypeNode(compilerNode.parent);
};

const markName = (node: Node, handled: Set<Node>, markRoot = true): void => {
  let current = node;
  while (Node.isPropertyAccessExpression(current) || Node.isElementAccessExpression(current) ||
    Node.isQualifiedName(current)) {
    handled.add(current);
    if (Node.isPropertyAccessExpression(current)) {
      handled.add(current.getNameNode());
      current = current.getExpression();
    } else if (Node.isQualifiedName(current)) {
      handled.add(current.getRight());
      current = current.getLeft();
    } else {
      const key = literalKey(current);
      if (key !== undefined) handled.add(key);
      current = current.getExpression();
    }
  }
  if (markRoot) handled.add(current);
};

const propertyName = (key: Node): string =>
  Node.isStringLiteral(key) ? key.getLiteralValue() : key.getText();

/** A bare specifier names a package; relative, absolute, `#` subpath and built-in specifiers do not. */
const packageOfSpecifier = (specifier: string | undefined): string | undefined =>
  specifier === undefined || /^[./#]/u.test(specifier) || isBuiltin(specifier) ? undefined : packageNameOf(specifier);

const installedPackageOf = (targetNode: Node): string | undefined => {
  const normalized = targetNode.getSourceFile().getFilePath().replaceAll("\\", "/");
  const installedAt = normalized.lastIndexOf("/node_modules/");
  if (installedAt < 0) return undefined;
  const parts = normalized.slice(installedAt + "/node_modules/".length).split("/");
  return parts[0]?.startsWith("@") === true ? parts.slice(0, 2).join("/") : parts[0];
};

/**
 * An import of a package that is not installed has no declaration: its alias keeps only the
 * import binding, and the specifier that binding was written with names the package.
 */
const unresolvedImportPackage = (symbol: MorphSymbol | undefined): string | undefined => {
  if (symbol?.isAlias() !== true) return undefined;
  const binding = symbol.getDeclarations()[0];
  if (binding === undefined) return undefined;
  if (Node.isImportEqualsDeclaration(binding)) {
    const reference = binding.getModuleReference();
    const expression = Node.isExternalModuleReference(reference) ? reference.getExpression() : undefined;
    return packageOfSpecifier(Node.isStringLiteral(expression) ? expression.getLiteralValue() : undefined);
  }
  return packageOfSpecifier(binding.getAncestors().find(Node.isImportDeclaration)?.getModuleSpecifierValue());
};

/** An unresolved target is attributed through the import binding of the written symbol. */
const externalPackageOf = (targetNode: Node | undefined, symbolNode: Node): string | undefined =>
  targetNode === undefined ? unresolvedImportPackage(symbolNode.getSymbol()) : installedPackageOf(targetNode);

/**
 * Only module-level and function-valued variables own their sites. A local value
 * (`const z = s['width']`) passes its sites to the enclosing declaration instead.
 */
const ownsSites = (node: Node, declarationFor: SymbolObservationOptions["declarationFor"]): boolean => {
  if (declarationFor(node) === undefined) return false;
  if (!Node.isVariableDeclaration(node)) return true;
  if (!Node.isIdentifier(node.getNameNode())) return false;
  const initializer = node.getInitializer();
  if (initializer !== undefined && (Node.isArrowFunction(initializer) || Node.isFunctionExpression(initializer))) return true;
  const parent = node.getVariableStatement()?.getParent();
  return parent !== undefined && Node.isSourceFile(parent);
};

/**
 * Captures resolved and unresolved sites together. Targets are emitted only from checker
 * declarations registered by this run; spelling alone never binds an unresolved local.
 */
export const collectSymbolObservations = (
  sourceFiles: Iterable<SourceFile>,
  options: SymbolObservationOptions,
): ObservedSymbol[] => {
  const observations: ObservedSymbol[] = [];
  for (const file of sourceFiles) {
    const filePath = projectPath(file, options.rootDirectory);
    const program = file.getProject().getProgram().compilerObject;
    if (program.getSourceFile(file.getFilePath()) !== file.compilerNode) continue;
    const checker = file.getProject().getTypeChecker();
    const callees = new Set<Node>();
    const handled = new Set<Node>();

    const append = (
      owner: Node,
      site: Node,
      operand: Node,
      kind: SymbolObservation["kind"],
      symbolNode = operand,
      signatureTarget?: Node,
      shadowedRequire?: true,
    ) => {
      const symbol = resolvedSymbol(symbolNode.getSymbol());
      const targetNode = symbol?.getValueDeclaration() ?? signatureTarget ?? symbol?.getDeclarations()?.[0];
      const target = targetNode === undefined ? undefined : options.declarationFor(targetNode);
      const ownerRef = options.declarationFor(owner);
      const text = options.print(site);
      const externalPackage = externalPackageOf(targetNode, symbolNode);
      const route = options.routeFor?.(operand, targetNode);
      observations.push({
        kind, span: spanOf(site, filePath),
        ...(ownerRef === undefined ? {} : { owner: ownerRef }),
        operand: operand.getText(), text, fingerprint: options.fingerprint(text),
        ...(target === undefined ? {} : { target }),
        ...(externalPackage === undefined ? {} : { externalPackage }),
        ...(route === undefined ? {} : { route }),
        ...(shadowedRequire ? { requireIsShadowed: true as const } : {}),
      });
    };

    walkSymbolNodes(file, file, (node) => (ownsSites(node, options.declarationFor) ? node : undefined), (node, owner) => {
      if (Node.isCallExpression(node) || Node.isNewExpression(node)) {
        const operand = operandOf(node.getExpression());
        callees.add(operand);
        markName(operand, handled, Node.isIdentifier(operand));
        if (operand.getKind() !== SyntaxKind.ImportKeyword) {
          const signature = checker.getResolvedSignature(node);
          const resolved = resolvedSymbol(operand.getSymbol());
          const target = resolved?.getValueDeclaration() ?? signature?.getDeclaration();
          const shadowed = Node.isCallExpression(node) && Node.isIdentifier(operand) &&
            operand.getText() === "require" && requireIsShadowed(operand);
          append(
            owner, node, operand, Node.isNewExpression(node) ? "construct" : "call",
            operand, target, shadowed ? true : undefined,
          );
        }
      } else if (Node.isExpressionWithTypeArguments(node) && Node.isHeritageClause(node.getParent())) {
        markName(node.getExpression(), handled, false);
        append(owner, node, node.getExpression(), "heritage");
      } else if (Node.isJsxOpeningElement(node) || Node.isJsxSelfClosingElement(node)) {
        const tag = node.getTagNameNode();
        markName(tag, handled, false);
        append(owner, node, tag, "jsx");
      } else if (Node.isBindingElement(node) && Node.isObjectBindingPattern(node.getParent()) && !node.getDotDotDotToken()) {
        const key = node.getPropertyNameNode() ?? (Node.isIdentifier(node.getNameNode()) ? node.getNameNode() : undefined);
        if (key !== undefined && (Node.isIdentifier(key) || Node.isStringLiteral(key) || Node.isNumericLiteral(key))) {
          const sourceType = checker.getTypeAtLocation(node.getParent()).getNonNullableType();
          const property = sourceType.getProperty(propertyName(key));
          const target = property?.getValueDeclaration() ?? property?.getDeclarations()?.[0] ?? key;
          append(owner, node, key, "reference", target);
        }
      } else if (!callees.has(node) && !handled.has(node) && Node.isElementAccessExpression(node)) {
        const key = literalKey(node);
        if (key === undefined) return;
        const sourceType = checker.getTypeAtLocation(node.getExpression()).getNonNullableType();
        const property = sourceType.getProperty(propertyName(key));
        handled.add(key);
        const target = property?.getValueDeclaration() ?? property?.getDeclarations()?.[0] ?? key;
        append(owner, node, node, inType(node) ? "type-reference" : "reference", target);
      } else if (!callees.has(node) && !handled.has(node) && isReference(node)) {
        append(owner, node, node, inType(node) ? "type-reference" : "reference");
      }
    });
  }
  return observations;
};
