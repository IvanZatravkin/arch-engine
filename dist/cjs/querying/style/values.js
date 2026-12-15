"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.stylePropertySignature = exports.styleCapabilitySignature = exports.collectStyleDefinitions = void 0;
/** Purpose: Collect style definitions selected by consumer-supplied framework syntax. */
const ts_morph_1 = require("ts-morph");
const jsx_1 = require("../jsx");
const symbols_1 = require("../symbols");
const value_walker_1 = require("./value-walker");
const stylePropertySignature = ({ name, selectors, valueSignature, }) => `${selectors.join("/")}:${name}=${valueSignature}`;
exports.stylePropertySignature = stylePropertySignature;
const styleCapabilitySignature = (properties) => [...new Set(properties.map(stylePropertySignature))].sort();
exports.styleCapabilitySignature = styleCapabilitySignature;
const matchesFactory = (node, factories) => factories.some((selector) => (0, symbols_1.comesFromPackageExport)(node, selector)) ||
    (ts_morph_1.Node.isPropertyAccessExpression(node) &&
        matchesFactory(node.getExpression(), factories));
const intrinsicOf = (node, factories) => {
    if (node === undefined)
        return undefined;
    if (ts_morph_1.Node.isPropertyAccessExpression(node) && matchesFactory(node.getExpression(), factories))
        return node.getName();
    return ts_morph_1.Node.isStringLiteral(node) || ts_morph_1.Node.isNoSubstitutionTemplateLiteral(node)
        ? node.getLiteralText()
        : undefined;
};
const constructionOf = (initializer, factories) => {
    if (ts_morph_1.Node.isTaggedTemplateExpression(initializer)) {
        const tag = initializer.getTag();
        if (ts_morph_1.Node.isCallExpression(tag) && matchesFactory(tag.getExpression(), factories)) {
            const target = tag.getArguments()[0];
            return { intrinsic: intrinsicOf(target, factories), styles: [initializer.getTemplate()], target };
        }
        if (ts_morph_1.Node.isPropertyAccessExpression(tag) && matchesFactory(tag.getExpression(), factories))
            return { intrinsic: tag.getName(), styles: [initializer.getTemplate()], target: undefined };
    }
    if (!ts_morph_1.Node.isCallExpression(initializer))
        return undefined;
    const expression = initializer.getExpression();
    if (ts_morph_1.Node.isCallExpression(expression) && matchesFactory(expression.getExpression(), factories)) {
        const target = expression.getArguments()[0];
        return {
            intrinsic: intrinsicOf(target, factories),
            styles: initializer.getArguments(),
            target,
        };
    }
    return ts_morph_1.Node.isPropertyAccessExpression(expression) &&
        matchesFactory(expression.getExpression(), factories)
        ? { intrinsic: expression.getName(), styles: initializer.getArguments(), target: undefined }
        : undefined;
};
const sourcePath = (source, rootDirectory) => {
    const normalized = source.getFilePath().replaceAll("\\", "/");
    const root = rootDirectory.replaceAll("\\", "/");
    return normalized.startsWith(`${root}/`) ? normalized.slice(root.length + 1) : normalized;
};
const attributeStyles = (attribute, selectors) => {
    if (!ts_morph_1.Node.isJsxAttribute(attribute))
        return [];
    const selector = selectors.find(({ name }) => name === attribute.getNameNode().getText());
    const initializer = attribute.getInitializer();
    if (selector === undefined || !ts_morph_1.Node.isJsxExpression(initializer))
        return [];
    const expression = initializer.getExpression();
    if (expression === undefined)
        return [];
    if (selector.helper === undefined)
        return [expression];
    if (ts_morph_1.Node.isCallExpression(expression) && (0, symbols_1.comesFromPackageExport)(expression.getExpression(), selector.helper))
        return expression.getArguments();
    return selector.helperMode === "unwrap" ? [expression] : [];
};
const jsxDefinitions = (source, filePath, rootDirectory, selectors, isSelector) => source.getDescendantsOfKind(ts_morph_1.SyntaxKind.JsxAttribute).flatMap((attribute) => {
    const styles = attributeStyles(attribute, selectors);
    if (styles.length === 0)
        return [];
    const opening = attribute.getFirstAncestor((ancestor) => ts_morph_1.Node.isJsxOpeningElement(ancestor) || ts_morph_1.Node.isJsxSelfClosingElement(ancestor));
    if (!ts_morph_1.Node.isJsxOpeningElement(opening) && !ts_morph_1.Node.isJsxSelfClosingElement(opening))
        return [];
    const tag = opening.getTagNameNode();
    const values = (0, value_walker_1.collectStyleValues)(styles, rootDirectory, isSelector);
    const name = attribute.getNameNode().getText();
    const tagName = tag.getText();
    return [{
            calls: [...values.calls].sort(),
            filePath,
            id: `${filePath}#${name}:${String(attribute.getStart())}`,
            intrinsic: (0, jsx_1.jsxIntrinsicName)(tag),
            column: attribute.getStart() - attribute.getStartLinePos() + 1,
            endColumn: attribute.getSourceFile().compilerNode.getLineAndCharacterOfPosition(attribute.getEnd()).character + 1,
            endLine: attribute.getSourceFile().compilerNode.getLineAndCharacterOfPosition(attribute.getEnd()).line + 1,
            line: attribute.getStartLineNumber(),
            properties: values.properties,
            symbol: `${tagName}.${name}`,
            target: (0, symbols_1.identitiesOf)(tag, rootDirectory),
            unresolved: [...values.unresolved].sort(),
            unknownValues: values.unknownValues,
        }];
});
const collectStyleDefinitions = (project, productionFiles, rootDirectory, config) => project.getSourceFiles().flatMap((source) => {
    const filePath = sourcePath(source, rootDirectory);
    if (!productionFiles.has(filePath))
        return [];
    const declarations = source.getVariableDeclarations().flatMap((declaration) => {
        const initializer = declaration.getInitializer();
        const construction = initializer === undefined
            ? undefined
            : constructionOf(initializer, config.factories);
        if (construction === undefined)
            return [];
        const values = (0, value_walker_1.collectStyleValues)(construction.styles, rootDirectory, config.isSelector);
        const symbol = declaration.getName();
        return [{
                calls: [...values.calls].sort(),
                filePath,
                id: `${filePath}#${symbol}`,
                intrinsic: construction.intrinsic,
                column: declaration.getStart() - declaration.getStartLinePos() + 1,
                endColumn: declaration.getSourceFile().compilerNode.getLineAndCharacterOfPosition(declaration.getEnd()).character + 1,
                endLine: declaration.getSourceFile().compilerNode.getLineAndCharacterOfPosition(declaration.getEnd()).line + 1,
                line: declaration.getStartLineNumber(),
                properties: values.properties,
                symbol,
                target: construction.target === undefined
                    ? []
                    : (0, symbols_1.identitiesOf)(construction.target, rootDirectory),
                unresolved: [...values.unresolved].sort(),
                unknownValues: values.unknownValues,
            }];
    });
    return [...declarations, ...jsxDefinitions(source, filePath, rootDirectory, config.jsxAttributes ?? [], config.isSelector)];
});
exports.collectStyleDefinitions = collectStyleDefinitions;
