"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.styleInputsOf = exports.staticPropertyName = exports.rootStyleBindings = exports.calledStyleBindings = void 0;
/** Purpose: Resolve exact styled-callback inputs flowing into one CSS declaration. */
const ts_morph_1 = require("ts-morph");
const symbols_1 = require("../symbols");
const wholeStyleProps = "*";
const callableOf = (node) => {
    if (ts_morph_1.Node.isArrowFunction(node) ||
        ts_morph_1.Node.isFunctionDeclaration(node) ||
        ts_morph_1.Node.isFunctionExpression(node))
        return node;
    if (!ts_morph_1.Node.isVariableDeclaration(node))
        return undefined;
    const initializer = node.getInitializer();
    return initializer !== undefined &&
        (ts_morph_1.Node.isArrowFunction(initializer) || ts_morph_1.Node.isFunctionExpression(initializer))
        ? initializer
        : undefined;
};
const bindingKey = (node, rootDirectory) => {
    const declaration = (0, symbols_1.resolvedSymbol)(node.getSymbol())?.getDeclarations()[0];
    return declaration === undefined
        ? undefined
        : `${(0, symbols_1.projectPath)(declaration.getSourceFile(), rootDirectory)}@${String(declaration.getStart())}`;
};
const addBinding = (bindings, node, inputs, rootDirectory) => {
    const key = bindingKey(node, rootDirectory);
    if (key !== undefined && inputs.size > 0)
        bindings.set(key, inputs);
};
const bindParameter = (bindings, parameter, origins, rootDirectory) => {
    const name = parameter.getNameNode();
    if (ts_morph_1.Node.isIdentifier(name)) {
        addBinding(bindings, name, origins, rootDirectory);
        return;
    }
    if (!ts_morph_1.Node.isObjectBindingPattern(name))
        return;
    for (const element of name.getElements()) {
        const local = element.getNameNode();
        if (ts_morph_1.Node.isIdentifier(local)) {
            const property = (element.getPropertyNameNode()?.getText() ?? local.getText()).replace(/^['"]|['"]$/gu, "");
            addBinding(bindings, local, origins.has(wholeStyleProps) ? new Set([property]) : origins, rootDirectory);
        }
    }
};
const identifierOrigins = (node, bindings, rootDirectory, seen) => {
    const bound = bindingKey(node, rootDirectory);
    const direct = bound === undefined ? undefined : bindings.get(bound);
    if (direct !== undefined)
        return new Set(direct);
    const declaration = (0, symbols_1.declarationsOf)(node)[0];
    return ts_morph_1.Node.isVariableDeclaration(declaration) || ts_morph_1.Node.isBindingElement(declaration)
        ? originsOf(declaration.getInitializer(), bindings, rootDirectory, seen)
        : new Set();
};
const elementAccessOrigins = (node, bindings, rootDirectory, seen) => {
    if (!ts_morph_1.Node.isElementAccessExpression(node))
        return new Set();
    const base = originsOf(node.getExpression(), bindings, rootDirectory, seen);
    const argument = node.getArgumentExpression();
    if (base.has(wholeStyleProps) &&
        argument !== undefined &&
        (ts_morph_1.Node.isStringLiteral(argument) || ts_morph_1.Node.isNoSubstitutionTemplateLiteral(argument)))
        return new Set([argument.getLiteralText()]);
    const origins = new Set(base);
    for (const origin of originsOf(argument, bindings, rootDirectory, seen))
        origins.add(origin);
    return origins;
};
function originsOf(node, bindings, rootDirectory, seen = new Set()) {
    if (node === undefined || seen.has(node))
        return new Set();
    seen.add(node);
    if (ts_morph_1.Node.isIdentifier(node))
        return identifierOrigins(node, bindings, rootDirectory, seen);
    if (ts_morph_1.Node.isPropertyAccessExpression(node)) {
        const base = originsOf(node.getExpression(), bindings, rootDirectory, seen);
        return base.has(wholeStyleProps) ? new Set([node.getName()]) : base;
    }
    if (ts_morph_1.Node.isElementAccessExpression(node))
        return elementAccessOrigins(node, bindings, rootDirectory, seen);
    const origins = new Set();
    for (const child of node.getChildren())
        for (const origin of originsOf(child, bindings, rootDirectory, seen))
            origins.add(origin);
    return origins;
}
const rootStyleBindings = (node, inherited, rootDirectory) => {
    const callable = callableOf(node);
    if (callable === undefined)
        return inherited;
    const bindings = new Map(inherited);
    for (const parameter of callable.getParameters())
        bindParameter(bindings, parameter, new Set([wholeStyleProps]), rootDirectory);
    return bindings;
};
exports.rootStyleBindings = rootStyleBindings;
const calledStyleBindings = (declaration, call, inherited, rootDirectory) => {
    const callable = callableOf(declaration);
    if (callable === undefined)
        return inherited;
    const bindings = new Map(inherited);
    callable.getParameters().forEach((parameter, index) => {
        const origins = originsOf(call.getArguments()[index], inherited, rootDirectory);
        bindParameter(bindings, parameter, origins, rootDirectory);
    });
    return bindings;
};
exports.calledStyleBindings = calledStyleBindings;
const styleInputsOf = (node, bindings, rootDirectory) => [...originsOf(node, bindings, rootDirectory)].filter((input) => input !== wholeStyleProps).sort();
exports.styleInputsOf = styleInputsOf;
const staticPropertyName = (node, rootDirectory, seen = new Set()) => {
    if (seen.has(node))
        return undefined;
    seen.add(node);
    if (ts_morph_1.Node.isStringLiteral(node) || ts_morph_1.Node.isNoSubstitutionTemplateLiteral(node))
        return node.getLiteralText();
    if (ts_morph_1.Node.isTemplateExpression(node))
        return node.getText().replace(/^`|`$/gu, "");
    if (!ts_morph_1.Node.isIdentifier(node))
        return undefined;
    const declaration = (0, symbols_1.declarationsOf)(node)[0];
    return ts_morph_1.Node.isVariableDeclaration(declaration) && declaration.getInitializer() !== undefined
        ? staticPropertyName(declaration.getInitializerOrThrow(), rootDirectory, seen)
        : undefined;
};
exports.staticPropertyName = staticPropertyName;
