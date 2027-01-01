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
exports.valueOrigins = exports.propertyName = exports.propagateValueBindings = exports.objectProperties = exports.createValueBindings = exports.collectSourceNodes = void 0;
/** Purpose: Resolve local bindings that preserve configured call-result provenance. */
const ast = __importStar(require("typescript7/ast"));
const ts7_symbols_1 = require("./ts7-symbols");
const propertyName = (property) => property.name.getText().replace(/^['"]|['"]$/gu, "");
exports.propertyName = propertyName;
const collectSourceNodes = (source) => {
    const calls = [];
    const elements = [];
    const identifiers = [];
    const properties = [];
    const shorthands = [];
    const variables = [];
    const visit = (node) => {
        if (ast.isCallExpression(node))
            calls.push(node);
        else if (ast.isJsxOpeningLikeElement(node))
            elements.push(node);
        else if (ast.isIdentifier(node))
            identifiers.push(node);
        else if (ast.isPropertyAssignment(node))
            properties.push(node);
        else if (ast.isShorthandPropertyAssignment(node)) {
            properties.push(node);
            shorthands.push(node);
        }
        else if (ast.isVariableDeclaration(node))
            variables.push(node);
        node.forEachChild(visit);
    };
    visit(source);
    return { calls, elements, identifiers, properties, shorthands, variables };
};
exports.collectSourceNodes = collectSourceNodes;
const shorthandDeclarations = (session, shorthands) => {
    const result = new Map();
    if (shorthands.length === 0)
        return result;
    const symbols = session.shorthands(shorthands);
    const present = [...new Set(symbols.filter((symbol) => symbol !== undefined))];
    if (present.length === 0)
        return result;
    const groups = session.symbolDeclarations(present);
    const values = session.valueDeclarations(present);
    const resolved = new Map();
    for (const [index, symbol] of present.entries()) {
        const nodes = groups[index];
        if (!nodes.every((node) => node !== undefined))
            continue;
        if (symbol.valueDeclaration && !values[index])
            continue;
        resolved.set(symbol, nodes);
    }
    shorthands.forEach((property, index) => {
        const symbol = symbols[index];
        if (symbol && ast.isIdentifier(property.name))
            result.set(property.name, resolved.get(symbol) ?? []);
    });
    return result;
};
const createValueBindings = (session, source, identifiers, shorthands) => {
    const declarations = shorthandDeclarations(session, shorthands);
    const shorthandNames = new Set(shorthands.map(({ name }) => name));
    const regular = identifiers.filter((identifier) => !shorthandNames.has(identifier));
    if (regular.length > 0)
        (0, ts7_symbols_1.primeSymbols)(session, regular);
    for (const identifier of regular)
        declarations.set(identifier, (0, ts7_symbols_1.declarationsOf)(session, identifier));
    return { declarations, objects: new Map(), source, values: new Map() };
};
exports.createValueBindings = createValueBindings;
const bindingDeclarations = (bindings, node) => {
    const result = [];
    const visit = (current) => {
        if (ast.isIdentifier(current))
            result.push(...(bindings.declarations.get(current) ?? []));
        current.forEachChild(visit);
    };
    visit(node);
    return result;
};
const addValues = (target, values) => {
    const size = target.size;
    for (const value of values)
        target.add(value);
    return target.size !== size;
};
const objectOrigins = (node, bindings, calls) => {
    if (ast.isAsExpression(node) ||
        ast.isParenthesizedExpression(node) ||
        ast.isSatisfiesExpression(node))
        return objectOrigins(node.expression, bindings, calls);
    if (ast.isCallExpression(node))
        return calls.get(node.getStart(bindings.source)) ?? new Map();
    if (!ast.isIdentifier(node))
        return new Map();
    for (const key of bindingDeclarations(bindings, node)) {
        const found = bindings.objects.get(key);
        if (found !== undefined)
            return found;
    }
    return new Map();
};
const valueOrigins = (node, bindings, calls) => {
    if (node === undefined)
        return new Set();
    if (ast.isIdentifier(node)) {
        const result = new Set();
        for (const key of bindingDeclarations(bindings, node))
            addValues(result, bindings.values.get(key) ?? []);
        return result;
    }
    if (ast.isPropertyAccessExpression(node)) {
        const result = new Set();
        addValues(result, objectOrigins(node.expression, bindings, calls).get(node.name.getText()) ?? []);
        return result;
    }
    const result = new Set();
    node.forEachChild((child) => {
        addValues(result, valueOrigins(child, bindings, calls));
    });
    return result;
};
exports.valueOrigins = valueOrigins;
const bindObject = (bindings, node, origins) => {
    let changed = false;
    for (const key of bindingDeclarations(bindings, node)) {
        const target = bindings.objects.get(key) ?? new Map();
        for (const [member, values] of origins) {
            const memberOrigins = target.get(member) ?? new Set();
            changed = addValues(memberOrigins, values) || changed;
            target.set(member, memberOrigins);
        }
        bindings.objects.set(key, target);
    }
    return changed;
};
const bindValue = (bindings, node, origins) => {
    let changed = false;
    for (const key of bindingDeclarations(bindings, node)) {
        const target = bindings.values.get(key) ?? new Set();
        changed = addValues(target, origins) || changed;
        bindings.values.set(key, target);
    }
    return changed;
};
const propagateValueBindings = (variables, bindings, calls) => {
    for (let changed = true; changed;) {
        changed = false;
        for (const variable of variables) {
            const initializer = variable.initializer;
            if (initializer === undefined)
                continue;
            const name = variable.name;
            const object = objectOrigins(initializer, bindings, calls);
            if (ast.isIdentifier(name)) {
                if (object.size > 0)
                    changed = bindObject(bindings, name, object) || changed;
                const values = valueOrigins(initializer, bindings, calls);
                if (values.size > 0)
                    changed = bindValue(bindings, name, values) || changed;
            }
            else if (ast.isObjectBindingPattern(name) || ast.isArrayBindingPattern(name)) {
                const array = ast.isArrayBindingPattern(name);
                name.elements.forEach((element, index) => {
                    if (!ast.isBindingElement(element))
                        return;
                    const target = element.name;
                    if (!target)
                        return;
                    if (array && (element.dotDotDotToken !== undefined || !ast.isIdentifier(target)))
                        return;
                    const member = array ? String(index) : element.propertyName?.getText() ?? target.getText();
                    const values = object.get(member);
                    if (values !== undefined)
                        changed = bindValue(bindings, target, values) || changed;
                });
            }
        }
    }
};
exports.propagateValueBindings = propagateValueBindings;
const objectProperties = (node, bindings, calls, seen = new Set()) => {
    if (seen.has(node))
        return [];
    seen.add(node);
    if (ast.isIdentifier(node)) {
        const initializer = bindings.declarations.get(node)?.find(ast.isVariableDeclaration)?.initializer;
        return initializer === undefined
            ? []
            : objectProperties(initializer, bindings, calls, seen);
    }
    if (!ast.isObjectLiteralExpression(node))
        return [];
    return node.properties.flatMap((property) => {
        if (ast.isSpreadAssignment(property))
            return objectProperties(property.expression, bindings, calls, seen);
        if (ast.isShorthandPropertyAssignment(property))
            return [{
                    name: propertyName(property),
                    origins: valueOrigins(property.name, bindings, calls),
                }];
        if (!ast.isPropertyAssignment(property))
            return [];
        return [{
                name: propertyName(property),
                origins: valueOrigins(property.initializer, bindings, calls),
            }];
    });
};
exports.objectProperties = objectProperties;
