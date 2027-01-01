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
exports.renderSignatures = renderSignatures;
/** Purpose: Render each declaration once and reuse its full signature for aliases and barrel exports. */
const astNs = __importStar(require("typescript7/ast"));
const declared_1 = require("./declared");
const declarations_1 = require("./declarations");
const format_1 = require("./format");
const { SyntaxKind, isArrowFunction, isBinaryExpression, isClassLikeDeclaration, isElementAccessExpression, isFunctionExpression, isIdentifier, isPropertyAccessExpression, isPropertyAssignment, isPropertySignatureDeclaration, isShorthandPropertyAssignment, isSignatureDeclaration, isVariableOrPropertyDeclaration, } = astNs;
const { EqualsToken } = SyntaxKind;
function renderFunctions(session, functions, formatters) {
    // Lookup failures indicate broken checker state. Only printer failures can be isolated.
    session.declarationSignatures(functions);
    const results = (0, format_1.formatBatch)(functions, formatters.print ?? session.formatSignatures, "Printer returned no signature.");
    const missing = functions.filter((node) => "detail" in results.get(node));
    const fallback = (0, format_1.formatBatch)(missing, formatters.format ?? ((nodes) => (0, format_1.formatSignatureText)(session, nodes)), "Type formatter returned no signature.");
    for (const [node, second] of fallback) {
        const first = results.get(node);
        if ("text" in second)
            results.set(node, second);
        else if ("detail" in first)
            results.set(node, { detail: `${first.detail} ${second.detail}` });
    }
    return results;
}
function resultFor(node, session, result) {
    if ("detail" in result)
        return (0, declared_1.unavailable)(node, session, result.detail);
    return { signature: result.text, evidence: { location: session.positionOf(node), basis: "compiler", status: "available" } };
}
function renderSignatures(session, targets, formatters = {}) {
    const subjects = new Map();
    const functions = new Set();
    const inferred = [];
    const classes = [];
    const rendered = new Map();
    for (const node of new Set(targets)) {
        if (isClassLikeDeclaration(node)) {
            classes.push(node);
            continue;
        }
        const assigned = isPropertyAssignment(node) ? node.initializer :
            isBinaryExpression(node) && node.operatorToken.kind === EqualsToken ? node.right : undefined;
        const fn = assigned && (isArrowFunction(assigned) || isFunctionExpression(assigned))
            ? assigned : (0, declarations_1.functionValue)(node);
        if (fn || isSignatureDeclaration(node)) {
            subjects.set(node, fn ?? node);
            functions.add(fn ?? node);
        }
        else if (isVariableOrPropertyDeclaration(node) || isPropertySignatureDeclaration(node)) {
            if (node.type)
                rendered.set(node, (0, declared_1.declaredSignature)(node.type, session, rendered));
            else
                inferred.push(node);
        }
        else if (assigned || isIdentifier(node) || isPropertyAccessExpression(node) ||
            isElementAccessExpression(node) || isShorthandPropertyAssignment(node)) {
            // A checker export can point at just a CommonJS spelling or write site.
            rendered.set(node, (0, declared_1.unavailable)(node, session, "The export has no declaration signature."));
        }
        else {
            rendered.set(node, (0, declared_1.declaredSignature)(node, session, rendered));
        }
    }
    session.types(inferred);
    const types = (0, format_1.formatBatch)(inferred, session.formatTypes, "Compiler returned no type signature.");
    for (const [node, result] of types)
        rendered.set(node, resultFor(node, session, result));
    const signatures = renderFunctions(session, [...functions], formatters);
    for (const [node, subject] of subjects)
        rendered.set(node, resultFor(subject, session, signatures.get(subject)));
    for (const node of classes)
        rendered.set(node, (0, declared_1.declaredSignature)(node, session, rendered));
    return rendered;
}
