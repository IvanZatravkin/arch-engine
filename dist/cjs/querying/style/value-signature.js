"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.styleValueSignature = void 0;
/** Purpose: Describe style-value AST structure for resolved capability comparison. */
const ts_morph_1 = require("ts-morph");
const symbols_1 = require("../symbols");
const parameterSignature = (node) => {
    const declaration = node.getSymbol()?.getDeclarations()[0];
    const parameter = ts_morph_1.Node.isParameterDeclaration(declaration)
        ? declaration
        : declaration?.getFirstAncestorByKind(ts_morph_1.SyntaxKind.Parameter);
    if (parameter === undefined)
        return undefined;
    const owner = parameter.getParent();
    if (!ts_morph_1.Node.isArrowFunction(owner) &&
        !ts_morph_1.Node.isFunctionDeclaration(owner) &&
        !ts_morph_1.Node.isFunctionExpression(owner) &&
        !ts_morph_1.Node.isMethodDeclaration(owner))
        return undefined;
    return `parameter:${String(owner.getParameters().indexOf(parameter))}`;
};
const literalSignature = (node) => {
    if (ts_morph_1.Node.isStringLiteral(node) ||
        ts_morph_1.Node.isNoSubstitutionTemplateLiteral(node) ||
        ts_morph_1.Node.isNumericLiteral(node))
        return `${node.getKindName()}:${JSON.stringify(node.getLiteralText())}`;
    if (node.getKind() === ts_morph_1.SyntaxKind.TrueKeyword ||
        node.getKind() === ts_morph_1.SyntaxKind.FalseKeyword ||
        node.getKind() === ts_morph_1.SyntaxKind.NullKeyword)
        return node.getKindName();
    return undefined;
};
const immutableValueOf = (node) => {
    const declaration = (0, symbols_1.declarationsOf)(node).find(ts_morph_1.Node.isVariableDeclaration);
    const initializer = declaration?.getInitializer();
    return declaration !== undefined &&
        initializer !== undefined &&
        declaration.getVariableStatement()?.getDeclarationKind() === ts_morph_1.VariableDeclarationKind.Const
        ? { declaration, initializer }
        : undefined;
};
const signatureOf = (node, rootDirectory, seen) => {
    if (node === undefined)
        return "undefined";
    if (ts_morph_1.Node.isParenthesizedExpression(node) ||
        ts_morph_1.Node.isAsExpression(node) ||
        ts_morph_1.Node.isSatisfiesExpression(node) ||
        ts_morph_1.Node.isNonNullExpression(node))
        return signatureOf(node.getExpression(), rootDirectory, seen);
    const literal = literalSignature(node);
    if (literal !== undefined)
        return literal;
    if (ts_morph_1.Node.isIdentifier(node)) {
        const parameter = parameterSignature(node);
        if (parameter !== undefined)
            return parameter;
        const immutable = immutableValueOf(node);
        if (immutable !== undefined && !seen.has(immutable.declaration)) {
            seen.add(immutable.declaration);
            const signature = signatureOf(immutable.initializer, rootDirectory, seen);
            seen.delete(immutable.declaration);
            return signature;
        }
        const identity = (0, symbols_1.identitiesOf)(node, rootDirectory).at(0);
        return identity === undefined ? "unresolved-identifier" : `symbol:${(0, symbols_1.identityKey)(identity)}`;
    }
    if (ts_morph_1.Node.isPropertyAccessExpression(node))
        return `member:${signatureOf(node.getExpression(), rootDirectory, seen)}.${node.getName()}`;
    if (ts_morph_1.Node.isElementAccessExpression(node))
        return `element:${signatureOf(node.getExpression(), rootDirectory, seen)}[${signatureOf(node.getArgumentExpression(), rootDirectory, seen)}]`;
    if (ts_morph_1.Node.isCallExpression(node))
        return `call:${signatureOf(node.getExpression(), rootDirectory, seen)}(${node
            .getArguments()
            .map((argument) => signatureOf(argument, rootDirectory, seen))
            .join(",")})`;
    return `${node.getKindName()}(${node
        .getChildren()
        .map((child) => signatureOf(child, rootDirectory, seen))
        .join(",")})`;
};
const styleValueSignature = (node, rootDirectory) => signatureOf(node, rootDirectory, new Set());
exports.styleValueSignature = styleValueSignature;
