"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.literalsOf = exports.selectorName = exports.literalValueOf = exports.scopeOf = exports.originOf = void 0;
/** Purpose: Resolve selector names and literal fragments for CSS property facts. */
const ts_morph_1 = require("ts-morph");
const symbols_1 = require("../symbols");
const originOf = (node, rootDirectory) => {
    const source = node.getSourceFile().compilerNode;
    const end = source.getLineAndCharacterOfPosition(node.getEnd());
    return {
        column: node.getStart() - node.getStartLinePos() + 1,
        endColumn: end.character + 1,
        endLine: end.line + 1,
        filePath: (0, symbols_1.projectPath)(node.getSourceFile(), rootDirectory),
        line: node.getStartLineNumber(),
    };
};
exports.originOf = originOf;
const scopeOf = (node, rootDirectory) => {
    const { column, filePath, line } = (0, exports.originOf)(node, rootDirectory);
    return `${filePath}:${line}:${column}`;
};
exports.scopeOf = scopeOf;
const literalValueOf = (node, seen = new Set()) => {
    if (node === undefined || seen.has(node))
        return undefined;
    seen.add(node);
    if (ts_morph_1.Node.isParenthesizedExpression(node) || ts_morph_1.Node.isAsExpression(node) ||
        ts_morph_1.Node.isSatisfiesExpression(node) || ts_morph_1.Node.isNonNullExpression(node))
        return (0, exports.literalValueOf)(node.getExpression(), seen);
    if (ts_morph_1.Node.isStringLiteral(node) || ts_morph_1.Node.isNoSubstitutionTemplateLiteral(node))
        return node.getLiteralText();
    if (ts_morph_1.Node.isNumericLiteral(node))
        return node.getLiteralValue();
    if (ts_morph_1.Node.isPrefixUnaryExpression(node)) {
        const operand = node.getOperand();
        if (ts_morph_1.Node.isNumericLiteral(operand)) {
            if (node.getOperatorToken() === ts_morph_1.SyntaxKind.MinusToken)
                return -operand.getLiteralValue();
            if (node.getOperatorToken() === ts_morph_1.SyntaxKind.PlusToken)
                return operand.getLiteralValue();
        }
    }
    if (node.getKindName() === "TrueKeyword")
        return true;
    if (node.getKindName() === "FalseKeyword")
        return false;
    if (node.getKindName() === "NullKeyword")
        return null;
    if (ts_morph_1.Node.isIdentifier(node)) {
        const declaration = (0, symbols_1.declarationsOf)(node).find(ts_morph_1.Node.isVariableDeclaration);
        if (declaration?.getVariableStatement()?.getDeclarationKind() === ts_morph_1.VariableDeclarationKind.Const)
            return (0, exports.literalValueOf)(declaration.getInitializer(), seen);
    }
    return undefined;
};
exports.literalValueOf = literalValueOf;
const selectorName = (name, isSelector) => /^[&@:>.#[*]/u.test(name) ||
    /(?:\s|[+~>])/u.test(name) ||
    isSelector?.(name) === true ||
    ["from", "to"].includes(name) ||
    /^\d+%$/u.test(name);
exports.selectorName = selectorName;
const literalsOf = (node) => {
    if (node === undefined)
        return [];
    return [node, ...node.getDescendants()].flatMap((candidate) => {
        if (ts_morph_1.Node.isStringLiteral(candidate) ||
            ts_morph_1.Node.isNoSubstitutionTemplateLiteral(candidate))
            return [candidate.getLiteralText()];
        return ts_morph_1.Node.isTemplateExpression(candidate)
            ? [
                candidate.getHead().getLiteralText(),
                ...candidate.getTemplateSpans().map((span) => span.getLiteral().getLiteralText()),
            ]
            : [];
    });
};
exports.literalsOf = literalsOf;
