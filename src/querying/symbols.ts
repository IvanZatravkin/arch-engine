/** Purpose: Resolve declarations, symbol identities, and configured package exports. */
import path from "node:path";

import { Node as MorphNode, type SourceFile, type Symbol as MorphSymbol } from "ts-morph";

interface PackageExportSelector {
  readonly packageName: string;
  readonly exportName: string;
}

type SymbolIdentity = { readonly file: string; readonly symbol: string };

const projectPath = (source: SourceFile, rootDirectory: string): string =>
  path.relative(rootDirectory, source.getFilePath()).replaceAll(path.sep, "/");

const resolvedSymbol = (symbol: MorphSymbol | undefined): MorphSymbol | undefined =>
  symbol?.isAlias() === true ? (symbol.getAliasedSymbol() ?? symbol) : symbol;

const declarationsOf = (node: MorphNode): MorphNode[] =>
  resolvedSymbol(node.getSymbol())?.getDeclarations() ?? [];

const declarationName = (declaration: MorphNode): string | undefined =>
  MorphNode.isVariableDeclaration(declaration) ||
  MorphNode.isFunctionDeclaration(declaration) ||
  MorphNode.isClassDeclaration(declaration) ||
  MorphNode.isInterfaceDeclaration(declaration) ||
  MorphNode.isTypeAliasDeclaration(declaration) ||
  MorphNode.isEnumDeclaration(declaration)
    ? declaration.getName()
    : declaration.getSymbol()?.getName();

const identitiesOf = (node: MorphNode, rootDirectory: string): SymbolIdentity[] =>
  declarationsOf(node).flatMap((declaration) => {
    const symbol = declarationName(declaration);
    return symbol === undefined
      ? []
      : [{ file: projectPath(declaration.getSourceFile(), rootDirectory), symbol }];
  });

const identityKey = ({ file, symbol }: SymbolIdentity): string => `${file}#${symbol}`;

const packageModule = (moduleName: string | undefined, packageName: string): boolean =>
  moduleName === packageName || moduleName?.startsWith(`${packageName}/`) === true;

const comesFromPackage = (node: MorphNode, packageName: string): boolean => {
  const packagePath = `/node_modules/${packageName}/`;
  return [...(node.getSymbol()?.getDeclarations() ?? []), ...declarationsOf(node)].some(
    (declaration) => {
      if (declaration.getSourceFile().getFilePath().replaceAll("\\", "/").includes(packagePath))
        return true;
      const imported = declaration.getAncestors().find(MorphNode.isImportDeclaration);
      const exported = declaration.getAncestors().find(MorphNode.isExportDeclaration);
      return packageModule(
        imported?.getModuleSpecifierValue() ?? exported?.getModuleSpecifierValue(),
        packageName,
      );
    },
  );
};

const directImportMatches = (node: MorphNode, selector: PackageExportSelector): boolean =>
  (node.getSymbol()?.getDeclarations() ?? []).some((declaration) => {
    const imported = declaration.getAncestors().find(MorphNode.isImportDeclaration);
    if (!packageModule(imported?.getModuleSpecifierValue(), selector.packageName)) return false;
    if (MorphNode.isImportSpecifier(declaration))
      return declaration.getName() === selector.exportName;
    const importClause = MorphNode.isImportClause(declaration)
      ? declaration
      : declaration.getAncestors().find(MorphNode.isImportClause);
    return selector.exportName === "default" && importClause?.getDefaultImport()?.getText() === node.getText();
  });

const comesFromPackageExport = (
  node: MorphNode,
  selector: PackageExportSelector,
  seen = new Set<MorphNode>(),
): boolean => {
  if (seen.has(node)) return false;
  seen.add(node);
  if (directImportMatches(node, selector)) return true;
  if (
    comesFromPackage(node, selector.packageName) &&
    resolvedSymbol(node.getSymbol())?.getName() === selector.exportName
  )
    return true;
  if (
    MorphNode.isPropertyAccessExpression(node) &&
    node.getName() === selector.exportName &&
    comesFromPackage(node.getExpression(), selector.packageName)
  )
    return true;
  return [node, ...(node.getSymbol()?.getDeclarations() ?? []), ...declarationsOf(node)].some(
    (declaration) => {
      if (MorphNode.isVariableDeclaration(declaration)) {
        const initializer = declaration.getInitializer();
        return initializer !== undefined && comesFromPackageExport(initializer, selector, seen);
      }
      if (MorphNode.isExportSpecifier(declaration))
        return declaration
          .getLocalTargetSymbol()
          ?.getDeclarations()
          .some((item) => comesFromPackageExport(item, selector, seen)) === true;
      return false;
    },
  );
};

export {
  comesFromPackage,
  comesFromPackageExport,
  declarationsOf,
  identitiesOf,
  identityKey,
  projectPath,
  resolvedSymbol,
};
export type { PackageExportSelector, SymbolIdentity };
