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
exports.literalsOf = exports.selectorName = exports.literalValueOf = exports.scopeOf = exports.originOf = void 0;
/** Purpose: Resolve selector names and literal fragments for CSS property facts. */
const ast = __importStar(require("typescript7/ast"));
const legacy_position_1 = require("../legacy-position");
const bindings_1 = require("./bindings");
const originOf = (node, lookup) => {
    const source = node.getSourceFile();
    const end = source.getLineAndCharacterOfPosition(node.getEnd());
    return {
        ...(0, legacy_position_1.legacyPosition)(node),
        endColumn: end.character + 1,
        endLine: end.line + 1,
        filePath: lookup.path(source),
    };
};
exports.originOf = originOf;
const scopeOf = (node, lookup) => {
    const { column, filePath, line } = (0, exports.originOf)(node, lookup);
    return `${filePath}:${line}:${column}`;
};
exports.scopeOf = scopeOf;
const literalValueOf = (node, lookup, seen = new Set()) => {
    if (node === undefined || seen.has(node))
        return undefined;
    seen.add(node);
    if (ast.isParenthesizedExpression(node) || ast.isAsExpression(node) ||
        ast.isSatisfiesExpression(node) || ast.isNonNullExpression(node))
        return (0, exports.literalValueOf)(node.expression, lookup, seen);
    if (ast.isStringLiteral(node) || ast.isNoSubstitutionTemplateLiteral(node))
        return node.text;
    if (ast.isNumericLiteral(node))
        return Number(node.text);
    if (ast.isPrefixUnaryExpression(node)) {
        const operand = node.operand;
        if (ast.isNumericLiteral(operand)) {
            if (node.operator === ast.SyntaxKind.MinusToken)
                return -Number(operand.text);
            if (node.operator === ast.SyntaxKind.PlusToken)
                return Number(operand.text);
        }
    }
    if (node.kind === ast.SyntaxKind.TrueKeyword)
        return true;
    if (node.kind === ast.SyntaxKind.FalseKeyword)
        return false;
    if (node.kind === ast.SyntaxKind.NullKeyword)
        return null;
    if (ast.isIdentifier(node)) {
        const declaration = lookup.declarations(node).find(ast.isVariableDeclaration);
        if (declaration && (0, bindings_1.isConst)(declaration))
            return (0, exports.literalValueOf)(declaration.initializer, lookup, seen);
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
    const literals = [];
    function visit(candidate) {
        if (ast.isStringLiteralLikeNode(candidate))
            literals.push(candidate.text);
        if (ast.isTemplateExpression(candidate))
            literals.push(candidate.head.text, ...candidate.templateSpans.map((span) => span.literal.text));
        candidate.forEachChild(visit);
    }
    visit(node);
    return literals;
};
exports.literalsOf = literalsOf;
