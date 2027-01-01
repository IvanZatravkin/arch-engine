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
exports.collectStyleValues = collectStyleValues;
/** Purpose: Resolve authored CSS values, selectors, helpers, and unresolved producers. */
const ast = __importStar(require("typescript7/ast"));
const ts7_symbols_1 = require("../ts7-symbols");
const branch_walker_1 = require("./branch-walker");
const call_walker_1 = require("./call-walker");
const input_provenance_1 = require("./input-provenance");
const property_metadata_1 = require("./property-metadata");
const value_signature_1 = require("./value-signature");
function isStructuredValue(node, lookup, seen = new Set()) {
    if (seen.has(node))
        return false;
    seen.add(node);
    if (ast.isObjectLiteralExpression(node) || ast.isArrayLiteralExpression(node) ||
        ast.isArrowFunction(node) || ast.isFunctionExpression(node) || ast.isFunctionDeclaration(node))
        return true;
    if (ast.isParenthesizedExpression(node) || ast.isAsExpression(node) ||
        ast.isSatisfiesExpression(node) || ast.isNonNullExpression(node))
        return isStructuredValue(node.expression, lookup, seen);
    if (!ast.isIdentifier(node) && !ast.isPropertyAccessExpression(node))
        return false;
    return lookup.declarations(node).some((declaration) => (ast.isVariableDeclaration(declaration) || ast.isPropertyDeclaration(declaration)) &&
        declaration.initializer !== undefined && isStructuredValue(declaration.initializer, lookup, seen));
}
function visitObject(node, path) {
    const { facts, lookup, bindings, selectors, producers, producerTargets, producerOccurrences } = path;
    const declarationScope = (0, property_metadata_1.scopeOf)(node, lookup);
    const child = { ...path, rootFunction: false };
    for (const property of node.properties) {
        if (ast.isSpreadAssignment(property)) {
            visitStyle(property.expression, child);
            continue;
        }
        const shorthand = ast.isShorthandPropertyAssignment(property);
        if (!shorthand && !ast.isPropertyAssignment(property))
            continue;
        const name = ast.isComputedPropertyName(property.name)
            ? (0, input_provenance_1.staticPropertyName)(property.name.expression, lookup)
            : property.name.getText().replace(/^['"]|['"]$/gu, "");
        if (name === undefined) {
            facts.unresolved.add(property.getText());
            continue;
        }
        const value = shorthand ? lookup.shorthand(property) : property.initializer;
        if (!shorthand && (0, property_metadata_1.selectorName)(name, facts.isSelector)) {
            visitStyle(value, { ...child, selectors: [...selectors, name] });
            continue;
        }
        const literalValue = (0, property_metadata_1.literalValueOf)(value, lookup);
        const origin = (0, property_metadata_1.originOf)(property, lookup);
        if (literalValue === undefined && !isStructuredValue(value, lookup))
            facts.unknownValues.push(origin);
        facts.properties.push({
            declarationScope,
            inputs: (0, input_provenance_1.styleInputsOf)(value, bindings, lookup),
            line: origin.line,
            literals: shorthand ? [] : (0, property_metadata_1.literalsOf)(value),
            literalValue, name, origin, producers, producerTargets, producerOccurrences, selectors,
            value: shorthand ? name : value.getText(),
            valueSignature: (0, value_signature_1.styleValueSignature)(value, lookup),
        });
        if (shorthand)
            continue;
        if (ast.isObjectLiteralExpression(value))
            visitObject(value, child);
        if (ast.isCallExpression(value))
            visitStyle(value, { ...child, facts: { ...facts, properties: [], unresolved: new Set() } });
    }
}
function visitReference(node, path) {
    const { lookup, facts } = path;
    const declaration = lookup.declarations(node).at(0);
    if (!declaration) {
        facts.unresolved.add(node.getText());
        return;
    }
    lookup.prime([declaration]);
    const identity = lookup.identities(node).at(0);
    if (identity)
        facts.calls.add((0, ts7_symbols_1.identityKey)(identity));
    visitStyle(declaration, {
        ...path,
        producers: identity ? [...path.producers, (0, ts7_symbols_1.identityKey)(identity)] : path.producers,
        producerTargets: [...path.producerTargets, (0, property_metadata_1.originOf)(declaration, lookup)],
        producerOccurrences: [...path.producerOccurrences, (0, property_metadata_1.originOf)(node, lookup)],
    });
}
function visitStyle(node, path) {
    const { facts, seen } = path;
    if (seen.has(node))
        return;
    seen.add(node);
    if (ast.isObjectLiteralExpression(node))
        visitObject(node, path);
    else if (ast.isArrayLiteralExpression(node))
        for (const element of node.elements)
            visitStyle(element, path);
    else if (ast.isCallExpression(node))
        (0, call_walker_1.visitStyleCall)(node, path, visitStyle);
    else if (ast.isVariableDeclaration(node)) {
        if (node.initializer)
            visitStyle(node.initializer, path);
        else
            facts.unresolved.add(node.getText());
    }
    else if (ast.isIdentifier(node) || ast.isPropertyAccessExpression(node))
        visitReference(node, path);
    else if (!(0, branch_walker_1.visitStyleBranch)(node, path, visitStyle) && node.kind !== ast.SyntaxKind.UndefinedKeyword)
        facts.unresolved.add(node.getText());
    seen.delete(node);
}
function collectStyleValues(styles, lookup, isSelector) {
    const facts = { calls: new Set(), isSelector, properties: [], unresolved: new Set(), unknownValues: [] };
    lookup.prime(styles);
    for (const style of styles)
        visitStyle(style, {
            facts, lookup, bindings: new Map(), seen: new Set(), rootFunction: true,
            producers: [], producerTargets: [], producerOccurrences: [], selectors: [],
        });
    return facts;
}
