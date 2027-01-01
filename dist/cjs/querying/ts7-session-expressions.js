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
exports.objectMapsOf = exports.objectMapNodes = exports.callLiteralsOf = void 0;
/** Purpose: Retain call literals and object map entries from the captured review syntax. */
const astNs = __importStar(require("typescript7/ast"));
const sync_1 = require("typescript7/sync");
const origins_1 = require("./ts7-evidence/origins");
const ts7_session_syntax_1 = require("./ts7-session-syntax");
const { SyntaxKind, isAsExpression, isCallExpression, isComputedPropertyName, isIdentifier, isNewExpression, isNoSubstitutionTemplateLiteral, isNonNullExpression, isNumericLiteral, isObjectLiteralExpression, isParenthesizedExpression, isPropertyAssignment, isSatisfiesExpression, isShorthandPropertyAssignment, isSpreadAssignment, isSpreadElement, isStringLiteral, isTypeAssertion, } = astNs;
const { ImportKeyword } = SyntaxKind;
const operand = (node) => isParenthesizedExpression(node) || isAsExpression(node) || isTypeAssertion(node) ||
    isNonNullExpression(node) || isSatisfiesExpression(node) ? operand(node.expression) : node;
const propertyName = (name) => isIdentifier(name) || isStringLiteral(name) ? name.text : undefined;
const callLiteralsOf = (session, calls, owners, ends = false, position = session.positionOf) => {
    const facts = [];
    const location = (node) => {
        const { line, column, endLine, endColumn } = position(node);
        return { line, column, ...(ends ? { endLine, endColumn } : {}) };
    };
    for (const call of calls) {
        if (!call.arguments?.length || call.expression.kind === ImportKeyword)
            continue;
        let scope = call.parent;
        while (scope && !owners.has(scope))
            scope = scope.parent;
        const owner = owners.get(scope);
        if (!owner)
            throw new Error("Missing call literal owner.");
        const callLocation = location(call);
        const callee = operand(call.expression).getText();
        const add = (literal, argument, property) => {
            if (!isStringLiteral(literal) && !isNoSubstitutionTemplateLiteral(literal))
                return;
            facts.push({
                filePath: owner.filePath, owner, callKind: isNewExpression(call) ? "construct" : "call",
                callLocation, callee, argument, ...(property === undefined ? {} : { property }),
                value: literal.text, location: location(literal),
            });
        };
        for (const [index, argument] of call.arguments.entries()) {
            if (isSpreadElement(argument))
                break;
            if (!isObjectLiteralExpression(argument)) {
                add(argument, index);
                continue;
            }
            for (const [p, property] of argument.properties.entries()) {
                if (!isPropertyAssignment(property))
                    continue;
                const name = propertyName(property.name);
                if (name === undefined || argument.properties.slice(p + 1).some((later) => isSpreadAssignment(later) || isComputedPropertyName(later.name) ||
                    propertyName(later.name) === name))
                    continue;
                add(property.initializer, index, name);
            }
        }
    }
    return facts;
};
exports.callLiteralsOf = callLiteralsOf;
const literalValues = (session, nodes) => {
    const values = new Map();
    const inferred = nodes.filter((node) => {
        if (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node))
            values.set(node, node.text);
        else if (isNumericLiteral(node))
            values.set(node, Number(node.text));
        else
            return (0, ts7_session_syntax_1.isChecked)(session, node.getSourceFile());
        return false;
    });
    for (const [i, type] of session.types(inferred).entries()) {
        if ((0, sync_1.isStringLiteralType)(type) || (0, sync_1.isNumberLiteralType)(type))
            values.set(inferred[i], type.value);
    }
    return values;
};
const mapCandidate = (variable) => {
    const freezes = [];
    let value = variable.initializer;
    while (value) {
        if (isAsExpression(value) || isSatisfiesExpression(value) || isParenthesizedExpression(value)) {
            value = value.expression;
        }
        else if (isCallExpression(value) && value.expression.getText() === "Object.freeze" && value.arguments.length === 1) {
            freezes.push(value);
            value = value.arguments[0];
        }
        else
            break;
    }
    return value && isObjectLiteralExpression(value) ? [{ variable, freezes, literal: value }] : [];
};
const objectMapNodes = (variables) => {
    const entryNodes = new Set();
    const freezeCalls = new Set();
    for (const { freezes, literal } of variables.flatMap(mapCandidate)) {
        for (const freeze of freezes)
            freezeCalls.add(freeze);
        for (const property of literal.properties) {
            if (isShorthandPropertyAssignment(property))
                entryNodes.add(property);
            else if (isPropertyAssignment(property))
                entryNodes.add(property.initializer);
        }
    }
    return { entryNodes, freezeCalls };
};
exports.objectMapNodes = objectMapNodes;
const objectMapsOf = (session, variables, resolution, describe, reference, position) => {
    const maps = variables.flatMap(mapCandidate);
    const literals = [];
    for (const { literal } of maps) {
        for (const property of literal.properties) {
            if (isShorthandPropertyAssignment(property)) {
                literals.push(property.name);
            }
            else if (isPropertyAssignment(property)) {
                literals.push(property.initializer);
                if (isComputedPropertyName(property.name))
                    literals.push(property.name.expression);
            }
        }
    }
    const values = literalValues(session, literals);
    const fromLibrary = (call) => {
        const site = resolution.sitesByNode.get(call);
        const symbol = site && resolution.answers.targets.get(site);
        if (!site || !symbol || resolution.answers.incomplete.has(site))
            return false;
        const declarations = resolution.answers.declarations(symbol);
        return declarations.length > 0 && declarations.every((target) => session.isLibrary(target.getSourceFile()));
    };
    return maps.flatMap(({ literal, variable, freezes }) => {
        if (!freezes.every(fromLibrary))
            return [];
        const ref = describe(variable);
        if (!ref)
            return [];
        const entries = literal.properties.map((property) => {
            const { line, column } = position(property);
            if (!isPropertyAssignment(property) && !isShorthandPropertyAssignment(property)) {
                return { key: property.getText(), line, column, target: undefined };
            }
            const { name } = property;
            const computed = isComputedPropertyName(name);
            const key = computed ? values.get(name.expression)
                : isNumericLiteral(name) ? Number(name.text) : propertyName(name) ?? name.getText();
            const shorthand = isShorthandPropertyAssignment(property);
            if (key === undefined || (!shorthand && !computed && key === "__proto__")) {
                return { key: name.getText(), line, column, target: undefined };
            }
            const value = values.get(shorthand ? name : property.initializer);
            const declaration = (0, origins_1.resolvedTarget)(shorthand ? property : property.initializer, resolution);
            const target = declaration && reference(declaration);
            return {
                key: String(key), line, column, target,
                ...(value === undefined ? {} : { value }),
            };
        });
        return [{ entries, ...ref }];
    });
};
exports.objectMapsOf = objectMapsOf;
