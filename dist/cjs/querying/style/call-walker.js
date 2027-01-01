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
exports.visitStyleCall = visitStyleCall;
/** Purpose: Resolve style helper calls and finite recipe-map branches. */
const ast = __importStar(require("typescript7/ast"));
const ts7_symbols_1 = require("../ts7-symbols");
const input_provenance_1 = require("./input-provenance");
const property_metadata_1 = require("./property-metadata");
function visitRecipeMap(call, expression, path, visit) {
    const { lookup, facts } = path;
    const declaration = lookup.declarations(expression.expression).find(ast.isVariableDeclaration);
    let initializer = declaration?.initializer;
    while (initializer && (ast.isAsExpression(initializer) || ast.isParenthesizedExpression(initializer) ||
        ast.isSatisfiesExpression(initializer)))
        initializer = initializer.expression;
    if (!declaration || !initializer || !ast.isObjectLiteralExpression(initializer)) {
        facts.unresolved.add(expression.getText());
        return;
    }
    lookup.prime([initializer]);
    for (const property of initializer.properties) {
        if (!ast.isPropertyAssignment(property))
            continue;
        const value = property.initializer;
        visit(value, {
            ...path,
            rootFunction: false,
            bindings: (0, input_provenance_1.calledStyleBindings)(value, call, path.bindings, lookup),
            producerTargets: [...path.producerTargets, (0, property_metadata_1.originOf)(declaration, lookup)],
            producerOccurrences: [...path.producerOccurrences, (0, property_metadata_1.originOf)(call, lookup)],
        });
    }
}
function visitStyleCall(node, path, visit) {
    const { lookup, facts } = path;
    const { expression } = node;
    const declaration = lookup.declarations(expression).find((candidate) => ast.isFunctionDeclaration(candidate) || ast.isVariableDeclaration(candidate));
    const identity = lookup.identities(expression).at(0);
    if (declaration && identity) {
        lookup.prime([declaration]);
        const key = (0, ts7_symbols_1.identityKey)(identity);
        facts.calls.add(key);
        visit(declaration, {
            ...path,
            bindings: (0, input_provenance_1.calledStyleBindings)(declaration, node, path.bindings, lookup),
            rootFunction: false,
            producers: [...path.producers, key],
            producerTargets: [...path.producerTargets, (0, property_metadata_1.originOf)(declaration, lookup)],
            producerOccurrences: [...path.producerOccurrences, (0, property_metadata_1.originOf)(node, lookup)],
        });
    }
    else if (ast.isElementAccessExpression(expression))
        visitRecipeMap(node, expression, path, visit);
    else if (ast.isCallExpression(expression))
        visit(expression, { ...path, rootFunction: false });
    else
        facts.unresolved.add(node.getText());
}
