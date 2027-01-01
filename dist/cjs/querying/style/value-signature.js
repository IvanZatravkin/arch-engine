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
exports.styleValueSignature = void 0;
/** Purpose: Describe style-value AST structure for resolved capability comparison. */
const ast = __importStar(require("typescript7/ast"));
const ts7_symbols_1 = require("../ts7-symbols");
const bindings_1 = require("./bindings");
const parameterSignature = (node, lookup) => {
    for (let declaration = lookup.declarations(node)[0]; declaration; declaration = declaration.parent) {
        if (!ast.isParameterDeclaration(declaration))
            continue;
        const owner = declaration.parent;
        if (ast.isArrowFunction(owner) || ast.isFunctionDeclaration(owner) ||
            ast.isFunctionExpression(owner) || ast.isMethodDeclaration(owner))
            return `parameter:${owner.parameters.indexOf(declaration)}`;
        break;
    }
    return undefined;
};
const literalSignature = (node) => {
    if (ast.isStringLiteral(node) ||
        ast.isNoSubstitutionTemplateLiteral(node) ||
        ast.isNumericLiteral(node))
        return `${ast.formatSyntaxKind(node.kind)}:${JSON.stringify(node.text)}`;
    if (node.kind === ast.SyntaxKind.TrueKeyword ||
        node.kind === ast.SyntaxKind.FalseKeyword ||
        node.kind === ast.SyntaxKind.NullKeyword)
        return ast.formatSyntaxKind(node.kind);
    return undefined;
};
const immutableValueOf = (node, lookup) => {
    const declaration = lookup.declarations(node).find(ast.isVariableDeclaration);
    const initializer = declaration?.initializer;
    return declaration !== undefined &&
        initializer !== undefined &&
        (0, bindings_1.isConst)(declaration)
        ? { declaration, initializer }
        : undefined;
};
const signatureOf = (node, lookup, seen) => {
    if (node === undefined)
        return "undefined";
    if (ast.isParenthesizedExpression(node) ||
        ast.isAsExpression(node) ||
        ast.isSatisfiesExpression(node) ||
        ast.isNonNullExpression(node))
        return signatureOf(node.expression, lookup, seen);
    const literal = literalSignature(node);
    if (literal !== undefined)
        return literal;
    if (ast.isIdentifier(node)) {
        const parameter = parameterSignature(node, lookup);
        if (parameter !== undefined)
            return parameter;
        const immutable = immutableValueOf(node, lookup);
        if (immutable !== undefined && !seen.has(immutable.declaration)) {
            seen.add(immutable.declaration);
            const signature = signatureOf(immutable.initializer, lookup, seen);
            seen.delete(immutable.declaration);
            return signature;
        }
        const identity = lookup.identities(node).at(0);
        return identity === undefined ? "unresolved-identifier" : `symbol:${(0, ts7_symbols_1.identityKey)(identity)}`;
    }
    if (ast.isPropertyAccessExpression(node))
        return `member:${signatureOf(node.expression, lookup, seen)}.${node.name.text}`;
    if (ast.isElementAccessExpression(node))
        return `element:${signatureOf(node.expression, lookup, seen)}[${signatureOf(node.argumentExpression, lookup, seen)}]`;
    if (ast.isCallExpression(node))
        return `call:${signatureOf(node.expression, lookup, seen)}(${node
            .arguments
            .map((argument) => signatureOf(argument, lookup, seen))
            .join(",")})`;
    return `${ast.formatSyntaxKind(node.kind)}(${node
        .getChildren()
        .map((child) => signatureOf(child, lookup, seen))
        .join(",")})`;
};
const styleValueSignature = (node, lookup) => signatureOf(node, lookup, new Set());
exports.styleValueSignature = styleValueSignature;
