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
exports.styleInputsOf = exports.staticPropertyName = exports.rootStyleBindings = exports.calledStyleBindings = void 0;
/** Purpose: Resolve exact styled-callback inputs flowing into one CSS declaration. */
const ast = __importStar(require("typescript7/ast"));
const wholeStyleProps = "*";
const callableOf = (node) => {
    if (ast.isArrowFunction(node) ||
        ast.isFunctionDeclaration(node) ||
        ast.isFunctionExpression(node))
        return node;
    if (!ast.isVariableDeclaration(node))
        return undefined;
    const initializer = node.initializer;
    return initializer !== undefined &&
        (ast.isArrowFunction(initializer) || ast.isFunctionExpression(initializer))
        ? initializer
        : undefined;
};
const addBinding = (bindings, node, inputs, lookup) => {
    const key = lookup.declarations(node)[0];
    if (key !== undefined && inputs.size > 0)
        bindings.set(key, inputs);
};
const bindParameter = (bindings, parameter, origins, lookup) => {
    const name = parameter.name;
    if (ast.isIdentifier(name)) {
        addBinding(bindings, name, origins, lookup);
        return;
    }
    if (!ast.isObjectBindingPattern(name))
        return;
    for (const element of name.elements) {
        const local = element.name;
        if (local && ast.isIdentifier(local)) {
            const property = (element.propertyName?.getText() ?? local.getText()).replace(/^['"]|['"]$/gu, "");
            addBinding(bindings, local, origins.has(wholeStyleProps) ? new Set([property]) : origins, lookup);
        }
    }
};
const identifierOrigins = (node, bindings, lookup, seen) => {
    const bound = lookup.declarations(node)[0];
    const direct = bound === undefined ? undefined : bindings.get(bound);
    if (direct !== undefined)
        return new Set(direct);
    return bound && (ast.isVariableDeclaration(bound) || ast.isBindingElement(bound))
        ? originsOf(bound.initializer, bindings, lookup, seen)
        : new Set();
};
const elementAccessOrigins = (node, bindings, lookup, seen) => {
    if (!ast.isElementAccessExpression(node))
        return new Set();
    const base = originsOf(node.expression, bindings, lookup, seen);
    const argument = node.argumentExpression;
    if (base.has(wholeStyleProps) &&
        argument !== undefined &&
        (ast.isStringLiteral(argument) || ast.isNoSubstitutionTemplateLiteral(argument)))
        return new Set([argument.text]);
    const origins = new Set(base);
    for (const origin of originsOf(argument, bindings, lookup, seen))
        origins.add(origin);
    return origins;
};
function originsOf(node, bindings, lookup, seen = new Set()) {
    if (node === undefined || seen.has(node))
        return new Set();
    seen.add(node);
    if (ast.isIdentifier(node))
        return identifierOrigins(node, bindings, lookup, seen);
    if (ast.isPropertyAccessExpression(node)) {
        const base = originsOf(node.expression, bindings, lookup, seen);
        return base.has(wholeStyleProps) ? new Set([node.name.text]) : base;
    }
    if (ast.isElementAccessExpression(node))
        return elementAccessOrigins(node, bindings, lookup, seen);
    const origins = new Set();
    node.forEachChild((child) => {
        for (const origin of originsOf(child, bindings, lookup, seen))
            origins.add(origin);
    });
    return origins;
}
const rootStyleBindings = (node, inherited, lookup) => {
    const callable = callableOf(node);
    if (callable === undefined)
        return inherited;
    const bindings = new Map(inherited);
    for (const parameter of callable.parameters)
        bindParameter(bindings, parameter, new Set([wholeStyleProps]), lookup);
    return bindings;
};
exports.rootStyleBindings = rootStyleBindings;
const calledStyleBindings = (declaration, call, inherited, lookup) => {
    const callable = callableOf(declaration);
    if (callable === undefined)
        return inherited;
    const bindings = new Map(inherited);
    callable.parameters.forEach((parameter, index) => {
        const origins = originsOf(call.arguments[index], inherited, lookup);
        bindParameter(bindings, parameter, origins, lookup);
    });
    return bindings;
};
exports.calledStyleBindings = calledStyleBindings;
const styleInputsOf = (node, bindings, lookup) => [...originsOf(node, bindings, lookup)].filter((input) => input !== wholeStyleProps).sort();
exports.styleInputsOf = styleInputsOf;
const staticPropertyName = (node, lookup, seen = new Set()) => {
    if (seen.has(node))
        return undefined;
    seen.add(node);
    if (ast.isStringLiteral(node) || ast.isNoSubstitutionTemplateLiteral(node))
        return node.text;
    if (ast.isTemplateExpression(node))
        return node.getText().replace(/^`|`$/gu, "");
    if (!ast.isIdentifier(node))
        return undefined;
    const declaration = lookup.declarations(node)[0];
    return declaration && ast.isVariableDeclaration(declaration) && declaration.initializer !== undefined
        ? staticPropertyName(declaration.initializer, lookup, seen)
        : undefined;
};
exports.staticPropertyName = staticPropertyName;
