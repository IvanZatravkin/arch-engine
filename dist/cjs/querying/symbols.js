"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolvedSymbol = exports.projectPath = exports.identityKey = exports.identitiesOf = exports.declarationsOf = exports.comesFromPackageExport = exports.comesFromPackage = void 0;
/** Purpose: Resolve declarations, symbol identities, and configured package exports. */
const node_path_1 = __importDefault(require("node:path"));
const ts_morph_1 = require("ts-morph");
const projectPath = (source, rootDirectory) => node_path_1.default.relative(rootDirectory, source.getFilePath()).replaceAll(node_path_1.default.sep, "/");
exports.projectPath = projectPath;
const resolvedSymbol = (symbol) => symbol?.isAlias() === true ? (symbol.getAliasedSymbol() ?? symbol) : symbol;
exports.resolvedSymbol = resolvedSymbol;
const declarationsOf = (node) => resolvedSymbol(node.getSymbol())?.getDeclarations() ?? [];
exports.declarationsOf = declarationsOf;
const declarationName = (declaration) => ts_morph_1.Node.isVariableDeclaration(declaration) ||
    ts_morph_1.Node.isFunctionDeclaration(declaration) ||
    ts_morph_1.Node.isClassDeclaration(declaration) ||
    ts_morph_1.Node.isInterfaceDeclaration(declaration) ||
    ts_morph_1.Node.isTypeAliasDeclaration(declaration) ||
    ts_morph_1.Node.isEnumDeclaration(declaration)
    ? declaration.getName()
    : declaration.getSymbol()?.getName();
const identitiesOf = (node, rootDirectory) => declarationsOf(node).flatMap((declaration) => {
    const symbol = declarationName(declaration);
    return symbol === undefined
        ? []
        : [{ file: projectPath(declaration.getSourceFile(), rootDirectory), symbol }];
});
exports.identitiesOf = identitiesOf;
const identityKey = ({ file, symbol }) => `${file}#${symbol}`;
exports.identityKey = identityKey;
const packageModule = (moduleName, packageName) => moduleName === packageName || moduleName?.startsWith(`${packageName}/`) === true;
const comesFromPackage = (node, packageName) => {
    const packagePath = `/node_modules/${packageName}/`;
    return [...(node.getSymbol()?.getDeclarations() ?? []), ...declarationsOf(node)].some((declaration) => {
        if (declaration.getSourceFile().getFilePath().replaceAll("\\", "/").includes(packagePath))
            return true;
        const imported = declaration.getAncestors().find(ts_morph_1.Node.isImportDeclaration);
        const exported = declaration.getAncestors().find(ts_morph_1.Node.isExportDeclaration);
        return packageModule(imported?.getModuleSpecifierValue() ?? exported?.getModuleSpecifierValue(), packageName);
    });
};
exports.comesFromPackage = comesFromPackage;
const directImportMatches = (node, selector) => (node.getSymbol()?.getDeclarations() ?? []).some((declaration) => {
    const imported = declaration.getAncestors().find(ts_morph_1.Node.isImportDeclaration);
    if (!packageModule(imported?.getModuleSpecifierValue(), selector.packageName))
        return false;
    if (ts_morph_1.Node.isImportSpecifier(declaration))
        return declaration.getName() === selector.exportName;
    const importClause = ts_morph_1.Node.isImportClause(declaration)
        ? declaration
        : declaration.getAncestors().find(ts_morph_1.Node.isImportClause);
    return selector.exportName === "default" && importClause?.getDefaultImport()?.getText() === node.getText();
});
const comesFromPackageExport = (node, selector, seen = new Set()) => {
    if (seen.has(node))
        return false;
    seen.add(node);
    if (directImportMatches(node, selector))
        return true;
    if (comesFromPackage(node, selector.packageName) &&
        resolvedSymbol(node.getSymbol())?.getName() === selector.exportName)
        return true;
    if (ts_morph_1.Node.isPropertyAccessExpression(node) &&
        node.getName() === selector.exportName &&
        comesFromPackage(node.getExpression(), selector.packageName))
        return true;
    return [node, ...(node.getSymbol()?.getDeclarations() ?? []), ...declarationsOf(node)].some((declaration) => {
        if (ts_morph_1.Node.isVariableDeclaration(declaration)) {
            const initializer = declaration.getInitializer();
            return initializer !== undefined && comesFromPackageExport(initializer, selector, seen);
        }
        if (ts_morph_1.Node.isExportSpecifier(declaration))
            return declaration
                .getLocalTargetSymbol()
                ?.getDeclarations()
                .some((item) => comesFromPackageExport(item, selector, seen)) === true;
        return false;
    });
};
exports.comesFromPackageExport = comesFromPackageExport;
