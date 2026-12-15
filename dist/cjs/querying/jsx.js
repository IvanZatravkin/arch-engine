"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.jsxIntrinsicName = exports.createJsxQuery = void 0;
/** Purpose: Select JSX elements by configured syntax and resolved package origins. */
const ts_morph_1 = require("ts-morph");
const symbols_1 = require("./symbols");
const index_1 = require("./index");
const matchesOrigin = (node, selector) => (0, symbols_1.comesFromPackageExport)(node, selector) ||
    (ts_morph_1.Node.isPropertyAccessExpression(node) &&
        (0, symbols_1.comesFromPackageExport)(node.getExpression(), selector));
const jsxIntrinsicName = (tag) => ts_morph_1.Node.isIdentifier(tag) && /^[a-z]/u.test(tag.getText()) ? tag.getText() : undefined;
exports.jsxIntrinsicName = jsxIntrinsicName;
const createJsxQuery = (config) => {
    if (config.id.trim().length === 0)
        throw new Error("JSX query id must be non-empty.");
    if (config.attributes?.some((name) => name.trim().length === 0) === true ||
        config.intrinsics?.some((name) => name.trim().length === 0) === true ||
        config.origins?.some(({ exportName, packageName }) => exportName.trim().length === 0 || packageName.trim().length === 0) === true)
        throw new Error("JSX query selectors must be non-empty.");
    const key = (0, index_1.defineFactKey)(config.id);
    return {
        key,
        collect: (context) => {
            const production = new Set(context.sourceModules
                .filter(({ kind }) => (0, index_1.isRuntimeModule)(kind)).map(({ filePath }) => filePath));
            return (0, index_1.requireQueryProject)(context).getSourceFiles().flatMap((source) => {
                const filePath = (0, symbols_1.projectPath)(source, context.rootDirectory);
                if (!production.has(filePath))
                    return [];
                const elements = [
                    ...source.getDescendantsOfKind(ts_morph_1.SyntaxKind.JsxOpeningElement),
                    ...source.getDescendantsOfKind(ts_morph_1.SyntaxKind.JsxSelfClosingElement),
                ].sort((left, right) => left.getStart() - right.getStart());
                return elements.flatMap((element) => {
                    const tag = element.getTagNameNode();
                    const tagName = tag.getText();
                    const intrinsic = jsxIntrinsicName(tag);
                    const origins = (config.origins ?? []).filter((selector) => matchesOrigin(tag, selector));
                    const selected = (config.intrinsics?.includes(intrinsic ?? "") ?? false) ||
                        origins.length > 0 ||
                        (config.intrinsics === undefined && config.origins === undefined);
                    if (!selected)
                        return [];
                    return [{
                            attributes: element.getAttributes().flatMap((attribute) => {
                                if (!ts_morph_1.Node.isJsxAttribute(attribute))
                                    return [];
                                const name = attribute.getNameNode().getText();
                                return config.attributes?.includes(name) === false
                                    ? []
                                    : [{ name, value: attribute.getInitializer()?.getText() ?? "" }];
                            }),
                            filePath,
                            intrinsic,
                            line: element.getStartLineNumber(),
                            origins,
                            tag: tagName,
                            target: (0, symbols_1.identitiesOf)(tag, context.rootDirectory),
                        }];
                });
            });
        },
    };
};
exports.createJsxQuery = createJsxQuery;
