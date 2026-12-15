"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.valueOrigins = exports.propagateValueBindings = exports.objectProperties = void 0;
/** Purpose: Resolve local bindings that preserve configured call-result provenance. */
const ts_morph_1 = require("ts-morph");
const symbols_1 = require("./symbols");
const bindingDeclarations = (node) => [node, ...node.getDescendants()]
    .filter(ts_morph_1.Node.isIdentifier)
    .flatMap((identifier) => {
    const parent = identifier.getParent();
    return ts_morph_1.Node.isShorthandPropertyAssignment(parent) && parent.getNameNode() === identifier
        ? parent.getValueSymbol()?.getDeclarations() ?? []
        : (0, symbols_1.declarationsOf)(identifier);
});
const addValues = (target, values) => {
    const size = target.size;
    for (const value of values)
        target.add(value);
    return target.size !== size;
};
const objectOrigins = (node, bindings, calls) => {
    if (ts_morph_1.Node.isAsExpression(node) ||
        ts_morph_1.Node.isParenthesizedExpression(node) ||
        ts_morph_1.Node.isSatisfiesExpression(node))
        return objectOrigins(node.getExpression(), bindings, calls);
    if (ts_morph_1.Node.isCallExpression(node))
        return calls.get(node.getStart()) ?? new Map();
    if (!ts_morph_1.Node.isIdentifier(node))
        return new Map();
    for (const key of bindingDeclarations(node)) {
        const found = bindings.objects.get(key);
        if (found !== undefined)
            return found;
    }
    return new Map();
};
const valueOrigins = (node, bindings, calls) => {
    if (node === undefined)
        return new Set();
    if (ts_morph_1.Node.isIdentifier(node)) {
        const result = new Set();
        for (const key of bindingDeclarations(node))
            addValues(result, bindings.values.get(key) ?? []);
        return result;
    }
    if (ts_morph_1.Node.isPropertyAccessExpression(node)) {
        const result = new Set();
        addValues(result, objectOrigins(node.getExpression(), bindings, calls).get(node.getName()) ?? []);
        return result;
    }
    const result = new Set();
    for (const child of node.getChildren())
        addValues(result, valueOrigins(child, bindings, calls));
    return result;
};
exports.valueOrigins = valueOrigins;
const bindObject = (bindings, node, origins) => {
    let changed = false;
    for (const key of bindingDeclarations(node)) {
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
    for (const key of bindingDeclarations(node)) {
        const target = bindings.values.get(key) ?? new Set();
        changed = addValues(target, origins) || changed;
        bindings.values.set(key, target);
    }
    return changed;
};
const propagateValueBindings = (source, bindings, calls) => {
    for (let changed = true; changed;) {
        changed = false;
        for (const variable of source.getDescendantsOfKind(ts_morph_1.SyntaxKind.VariableDeclaration)) {
            const initializer = variable.getInitializer();
            if (initializer === undefined)
                continue;
            const name = variable.getNameNode();
            const object = objectOrigins(initializer, bindings, calls);
            if (ts_morph_1.Node.isIdentifier(name)) {
                if (object.size > 0)
                    changed = bindObject(bindings, name, object) || changed;
                const values = valueOrigins(initializer, bindings, calls);
                if (values.size > 0)
                    changed = bindValue(bindings, name, values) || changed;
            }
            else if (ts_morph_1.Node.isObjectBindingPattern(name) || ts_morph_1.Node.isArrayBindingPattern(name)) {
                const array = ts_morph_1.Node.isArrayBindingPattern(name);
                name.getElements().forEach((element, index) => {
                    if (!ts_morph_1.Node.isBindingElement(element))
                        return;
                    const target = element.getNameNode();
                    if (array && (element.getDotDotDotToken() !== undefined || !ts_morph_1.Node.isIdentifier(target)))
                        return;
                    const member = array ? String(index) : element.getPropertyNameNode()?.getText() ?? element.getName();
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
    if (ts_morph_1.Node.isIdentifier(node)) {
        const initializer = (0, symbols_1.declarationsOf)(node).find(ts_morph_1.Node.isVariableDeclaration)?.getInitializer();
        return initializer === undefined
            ? []
            : objectProperties(initializer, bindings, calls, seen);
    }
    if (!ts_morph_1.Node.isObjectLiteralExpression(node))
        return [];
    return node.getProperties().flatMap((property) => {
        if (ts_morph_1.Node.isSpreadAssignment(property))
            return objectProperties(property.getExpression(), bindings, calls, seen);
        if (ts_morph_1.Node.isShorthandPropertyAssignment(property))
            return [{
                    name: property.getName(),
                    origins: valueOrigins(property.getNameNode(), bindings, calls),
                }];
        if (!ts_morph_1.Node.isPropertyAssignment(property))
            return [];
        return [{
                name: property.getName().replace(/^['"]|['"]$/gu, ""),
                origins: valueOrigins(property.getInitializer(), bindings, calls),
            }];
    });
};
exports.objectProperties = objectProperties;
