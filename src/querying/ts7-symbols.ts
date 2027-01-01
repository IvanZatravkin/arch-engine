/** Purpose: Keep import provenance distinct from the declaration identity of the resolved binding. */
import path from "node:path";
import * as astNs from "typescript7/ast";
import type { Node, SourceFile } from "typescript7/ast";
import type { Symbol as CompilerSymbol } from "typescript7/sync";
import type { QuerySession } from "./ts7-session";

const {
  isClassDeclaration, isEnumDeclaration, isExportDeclaration, isExportSpecifier,
  isFunctionDeclaration, isImportClause, isImportDeclaration, isImportSpecifier,
  isInterfaceDeclaration, isPropertyAccessExpression, isStringLiteralLikeNode,
  isTypeAliasDeclaration, isVariableDeclaration,
} = astNs;

export interface PackageExportSelector {
  readonly packageName: string;
  readonly exportName: string;
}

export type SymbolIdentity = { readonly file: string; readonly symbol: string };

export const projectPath = (source: SourceFile, rootDirectory: string, session?: QuerySession): string =>
  session?.dependencyPathOf(source) ?? path.relative(rootDirectory, source.fileName).replaceAll(path.sep, "/");

export const identityKey = ({ file, symbol }: SymbolIdentity): string => `${file}#${symbol}`;

const present = <T>(item: T | undefined): item is T => item !== undefined;

// Walk the frontier of value bindings together. The session memoizes both hits and misses for
// later selector queries. A receiver can retain import provenance even when a member is unknown.
export function primeSymbols(session: QuerySession, nodes: readonly Node[]): void {
  const seen = new Set<Node>();
  const pending: Node[] = [];
  const add = (node: Node | undefined) => {
    while (node && !seen.has(node)) {
      seen.add(node);
      pending.push(node);
      node = isPropertyAccessExpression(node) ? node.expression : undefined;
    }
  };
  nodes.forEach(add);
  while (pending.length) {
    const sites = pending.splice(0);
    const raw = session.symbols(sites).filter(present);
    const targets = session.aliases(raw).filter(present);
    const symbols = [...new Set([...raw, ...targets])];
    const declarations = session.symbolDeclarations(symbols).flat().filter(present);
    session.valueDeclarations(symbols);
    const exports = declarations.filter(isExportSpecifier);
    for (const declaration of [...sites, ...declarations]) {
      if (isVariableDeclaration(declaration)) add(declaration.initializer);
    }
    if (exports.length) {
      const locals = session.exportLocalTargets(exports).filter(present);
      for (const group of session.symbolDeclarations(locals)) {
        for (const local of group) add(local);
      }
    }
  }
}

export const resolvedSymbol = (session: QuerySession, symbol: CompilerSymbol | undefined) =>
  symbol && session.aliases([symbol])[0];

const declarations = (session: QuerySession, symbol: CompilerSymbol | undefined): Node[] =>
  symbol ? session.symbolDeclarations([symbol])[0].filter(present) : [];

// A surviving import still proves where the spelling came from. It cannot establish
// an identity if a sibling declaration of the binding or its target is unavailable.
function completeBinding(session: QuerySession, node: Node) {
  const [raw] = session.symbols([node]);
  const target = resolvedSymbol(session, raw);
  if (!raw || !target) return undefined;
  const symbols = raw === target ? [target] : [target, raw];
  const groups = session.symbolDeclarations(symbols);
  const values = session.valueDeclarations(symbols);
  if (symbols.some((symbol, i) => symbol.valueDeclaration && !values[i])) return undefined;
  const [nodes, imports] = groups;
  if (!nodes.every(present) || imports?.includes(undefined)) return undefined;
  return { target, nodes };
}

export const declarationsOf = (session: QuerySession, node: Node): Node[] =>
  completeBinding(session, node)?.nodes.slice() ?? [];

export function identitiesOf(session: QuerySession, node: Node, rootDirectory: string): SymbolIdentity[] {
  const binding = completeBinding(session, node);
  if (!binding) return [];
  return binding.nodes.flatMap((declaration) => {
    const symbol = isVariableDeclaration(declaration) || isFunctionDeclaration(declaration) ||
      isClassDeclaration(declaration) || isInterfaceDeclaration(declaration) ||
      isTypeAliasDeclaration(declaration) || isEnumDeclaration(declaration)
      ? declaration.name?.getText()
      : binding.target.name;
    return symbol === undefined ? [] : [{ file: projectPath(declaration.getSourceFile(), rootDirectory, session), symbol }];
  });
}

function moduleOf(declaration: Node): string | undefined {
  for (let node = declaration.parent; node; node = node.parent) {
    if (isImportDeclaration(node) || isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier;
      return specifier && isStringLiteralLikeNode(specifier) ? specifier.text : undefined;
    }
  }
  return undefined;
}

const packageModule = (module: string | undefined, name: string): boolean =>
  module === name || module?.startsWith(`${name}/`) === true;

export const comesFromPackage = (session: QuerySession, node: Node, name: string): boolean => {
  const raw = session.symbols([node])[0];
  const origins = [...declarations(session, raw), ...declarations(session, resolvedSymbol(session, raw))];
  return origins.some((declaration) => {
    const source = declaration.getSourceFile();
    const file = session.dependencyPathOf(source) ?? session.pathOf(source);
    return Boolean(file && `/${file}`.includes(`/node_modules/${name}/`)) || packageModule(moduleOf(declaration), name);
  });
};

const directImportMatches = (declaration: Node, selector: PackageExportSelector): boolean => {
  if (!packageModule(moduleOf(declaration), selector.packageName)) return false;
  if (isImportSpecifier(declaration)) {
    return (declaration.propertyName ?? declaration.name).text === selector.exportName;
  }
  return isImportClause(declaration) && !!declaration.name && selector.exportName === "default";
};

export function comesFromPackageExport(
  session: QuerySession, node: Node, selector: PackageExportSelector, seen = new Set<Node>(),
): boolean {
  if (seen.has(node)) return false;
  seen.add(node);
  const raw = session.symbols([node])[0];
  const imports = declarations(session, raw);
  if (imports.some((declaration) => directImportMatches(declaration, selector))) return true;
  const target = resolvedSymbol(session, raw);
  if (target?.name === selector.exportName && comesFromPackage(session, node, selector.packageName)) return true;
  if (isPropertyAccessExpression(node) && node.name.text === selector.exportName &&
    comesFromPackage(session, node.expression, selector.packageName)) return true;
  return [node, ...imports, ...declarations(session, target)].some((declaration) => {
    if (isVariableDeclaration(declaration) && declaration.initializer) {
      return comesFromPackageExport(session, declaration.initializer, selector, seen);
    }
    if (!isExportSpecifier(declaration)) return false;
    const local = session.exportLocalTargets([declaration])[0];
    return declarations(session, local).some((item) =>
      directImportMatches(item, selector) || comesFromPackageExport(session, item, selector, seen));
  });
}
