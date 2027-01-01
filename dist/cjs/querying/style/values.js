"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.stylePropertySignature = exports.styleCapabilitySignature = exports.collectStyleDefinitions = void 0;
/** Purpose: Collect style definitions selected by consumer-supplied framework syntax. */
const ast = __importStar(require("typescript7/ast"));
const jsx_1 = require("../jsx");
const ts7_session_syntax_1 = require("../ts7-session-syntax");
const bindings_1 = require("./bindings");
const property_metadata_1 = require("./property-metadata");
const value_walker_1 = require("./value-walker");
const stylePropertySignature = ({ name, selectors, valueSignature, }) => `${selectors.join("/")}:${name}=${valueSignature}`;
exports.stylePropertySignature = stylePropertySignature;
const styleCapabilitySignature = (properties) => [...new Set(properties.map(stylePropertySignature))].sort();
exports.styleCapabilitySignature = styleCapabilitySignature;
const matchesFactory = (node, factories, lookup) => factories.some((selector) => lookup.matches(node, selector)) ||
    (ast.isPropertyAccessExpression(node) && matchesFactory(node.expression, factories, lookup));
function constructionOf(initializer, factories, lookup) {
    if (!ast.isTaggedTemplateExpression(initializer) && !ast.isCallExpression(initializer))
        return undefined;
    const expression = ast.isCallExpression(initializer) ? initializer.expression : initializer.tag;
    const styles = ast.isCallExpression(initializer) ? initializer.arguments : [initializer.template];
    if (ast.isCallExpression(expression) && matchesFactory(expression.expression, factories, lookup)) {
        const target = expression.arguments[0];
        const intrinsic = target && ast.isPropertyAccessExpression(target) && matchesFactory(target.expression, factories, lookup)
            ? target.name.text
            : target && ast.isStringLiteralLikeNode(target) ? target.text : undefined;
        return { intrinsic, styles, target };
    }
    if (ast.isPropertyAccessExpression(expression) && matchesFactory(expression.expression, factories, lookup))
        return { intrinsic: expression.name.text, styles, target: undefined };
    return undefined;
}
function attributeStyles(attribute, selectors, lookup) {
    const selector = selectors.find(({ name }) => name === attribute.name.getText());
    const { initializer } = attribute;
    if (!selector || !initializer || !ast.isJsxExpression(initializer) || !initializer.expression)
        return [];
    const expression = initializer.expression;
    if (!selector.helper)
        return [expression];
    if (ast.isCallExpression(expression) && lookup.matches(expression.expression, selector.helper))
        return expression.arguments;
    return selector.helperMode === "unwrap" ? [expression] : [];
}
function definition(lookup, isSelector, node, symbol, id, { styles, intrinsic, target }) {
    const values = (0, value_walker_1.collectStyleValues)(styles, lookup, isSelector);
    return {
        ...(0, property_metadata_1.originOf)(node, lookup),
        calls: [...values.calls].sort(),
        id, intrinsic, symbol,
        properties: values.properties,
        target: target ? lookup.identities(target) : [],
        unresolved: [...values.unresolved].sort(),
        unknownValues: values.unknownValues,
    };
}
function collectFile(session, filePath, root, config) {
    if (!/\.[cm]?[jt]sx?$/iu.test(filePath))
        return [];
    const source = (0, ts7_session_syntax_1.selectedSource)(session, filePath);
    const checked = (0, ts7_session_syntax_1.isChecked)(session, source);
    const lookup = (0, bindings_1.styleBindings)(session, root, checked);
    const declarations = [];
    const attributes = [];
    const selectors = config.jsxAttributes ?? [];
    const candidates = [];
    for (const statement of source.statements) {
        if (!ast.isVariableStatement(statement))
            continue;
        for (const declaration of statement.declarationList.declarations) {
            const value = declaration.initializer;
            if (!value || (!ast.isCallExpression(value) && !ast.isTaggedTemplateExpression(value)))
                continue;
            declarations.push(declaration);
            const callee = ast.isCallExpression(value) ? value.expression : value.tag;
            candidates.push(ast.isCallExpression(callee) ? callee.expression : callee);
        }
    }
    const visit = (node) => {
        if (ast.isJsxAttribute(node) && selectors.some(({ name }) => name === node.name.getText())) {
            const opening = node.parent.parent;
            if (ast.isJsxOpeningLikeElement(opening)) {
                attributes.push({ attribute: node, tag: opening.tagName });
                candidates.push(opening.tagName);
                if (node.initializer)
                    candidates.push(node.initializer);
            }
        }
        node.forEachChild(visit);
    };
    if (selectors.length)
        visit(source);
    lookup.prime(candidates);
    const results = [];
    for (const declaration of declarations) {
        const construction = constructionOf(declaration.initializer, config.factories, lookup);
        if (!construction)
            continue;
        const symbol = declaration.name.getText();
        results.push(definition(lookup, config.isSelector, declaration, symbol, `${filePath}#${symbol}`, construction));
    }
    for (const { attribute, tag } of attributes) {
        const styles = attributeStyles(attribute, selectors, lookup);
        if (!styles.length)
            continue;
        const name = attribute.name.getText();
        results.push(definition(lookup, config.isSelector, attribute, `${tag.getText()}.${name}`, `${filePath}#${name}:${attribute.getStart()}`, { styles, intrinsic: (0, jsx_1.jsxIntrinsicName)(tag), target: tag }));
    }
    return results;
}
const collectStyleDefinitions = (session, productionFiles, root, config) => [...productionFiles].flatMap((file) => collectFile(session, file, root, config));
exports.collectStyleDefinitions = collectStyleDefinitions;
