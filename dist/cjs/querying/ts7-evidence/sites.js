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
exports.operandOf = operandOf;
exports.accessRoot = accessRoot;
exports.literalKey = literalKey;
exports.planSites = planSites;
/** Purpose: Select review and legacy occurrences from the same ordered syntax index. */
const astNs = __importStar(require("typescript7/ast"));
const declarations_1 = require("./declarations");
const { SyntaxKind, isBindingElement, isBreakOrContinueStatement, isElementAccessExpression, isExpressionWithTypeArguments, isHeritageClause, isIdentifier, isImportClause, isImportEqualsDeclaration, isImportOrExportSpecifier, isImportTypeNode, isJsxAttribute, isJsxNamespacedName, isLabeledStatement, isMetaProperty, isNamespaceExport, isNamespaceImport, isNumericLiteral, isObjectBindingPattern, isPartOfTypeNode, isQualifiedName, isStringLiteral, isStringLiteralLikeNode, isTypeQueryNode, isTypeReferenceNode, } = astNs;
const { AsExpression, BindingElement, CallExpression, ElementAccessExpression, ExpressionWithTypeArguments, Identifier, ImportKeyword, JsxClosingElement, JsxOpeningElement, JsxSelfClosingElement, NewExpression, NonNullExpression, ParenthesizedExpression, PropertyAccessExpression, QualifiedName, SatisfiesExpression, ShorthandPropertyAssignment, SourceFile, TypeAssertionExpression, TypeReference, } = SyntaxKind;
function operandOf(input) {
    let node = input;
    for (;;) {
        switch (node.kind) {
            case ParenthesizedExpression:
            case AsExpression:
            case TypeAssertionExpression:
            case NonNullExpression:
            case SatisfiesExpression:
                node = node.expression;
                continue;
            default:
                return node;
        }
    }
}
function accessRoot(input) {
    let node = input;
    for (;;) {
        switch (node.kind) {
            case PropertyAccessExpression:
            case ElementAccessExpression:
                node = node.expression;
                continue;
            case QualifiedName:
                node = node.left;
                continue;
            default:
                return node;
        }
    }
}
function literalKey(node) {
    if (node.kind !== ElementAccessExpression)
        return undefined;
    const key = node.argumentExpression;
    return isStringLiteralLikeNode(key) || isNumericLiteral(key) ? key : undefined;
}
function markAccess(node, handled, markRoot) {
    for (;;) {
        const kind = node.kind;
        if (kind === QualifiedName) {
            const qn = node;
            handled.add(qn);
            handled.add(qn.right);
            node = qn.left;
        }
        else if (kind === PropertyAccessExpression || kind === ElementAccessExpression) {
            handled.add(node);
            if (kind === PropertyAccessExpression)
                handled.add(node.name);
            const key = literalKey(node);
            if (key)
                handled.add(key);
            node = node.expression;
        }
        else {
            break;
        }
    }
    if (markRoot)
        handled.add(node);
}
const isReference = (node) => {
    switch (node.kind) {
        case PropertyAccessExpression:
        case QualifiedName:
        case ShorthandPropertyAssignment:
            return true;
        case ElementAccessExpression:
            return literalKey(node) !== undefined;
        case Identifier:
            break;
        default:
            return false;
    }
    const { parent } = node;
    if (isImportOrExportSpecifier(parent) || isImportClause(parent) || isNamespaceImport(parent) ||
        isNamespaceExport(parent) || isImportEqualsDeclaration(parent) || isJsxAttribute(parent) ||
        isJsxNamespacedName(parent) || isMetaProperty(parent) || isLabeledStatement(parent) ||
        isBreakOrContinueStatement(parent))
        return false;
    if (isQualifiedName(parent) && parent.right === node)
        return false;
    if (isBindingElement(parent) && parent.propertyName === node)
        return false;
    return (0, declarations_1.nameNode)(parent) !== node;
};
function planSites(nodes) {
    const result = [];
    const callees = new Set();
    const handled = new Set();
    let closing;
    for (const node of nodes) {
        const nodeKind = node.kind;
        if (nodeKind === SourceFile) {
            closing = undefined;
            continue;
        }
        if (nodeKind === JsxClosingElement)
            closing = node;
        if (closing && node.end <= closing.end)
            continue;
        if (nodeKind === CallExpression || nodeKind === NewExpression) {
            const call = node;
            const operand = operandOf(call.expression);
            callees.add(operand);
            markAccess(operand, handled, operand.kind === Identifier);
            if (operand.kind === ImportKeyword)
                continue;
            const key = literalKey(operand);
            result.push({
                node, operand, kind: nodeKind === NewExpression ? "construct" : "call", review: true, legacy: true,
                ...(key && operand.kind === ElementAccessExpression
                    ? { property: { source: operand.expression, key: key.text } } : {}),
            });
            continue;
        }
        if ((nodeKind === ExpressionWithTypeArguments || nodeKind === TypeReference) && isHeritageClause(node.parent)) {
            // The type name also has its own type-reference occurrence, distinct from the full heritage span.
            const operand = isTypeReferenceNode(node) ? node.typeName : node.expression;
            if (isExpressionWithTypeArguments(node))
                markAccess(operand, handled, false);
            result.push({ node, operand, kind: "heritage", review: true, legacy: false });
            continue;
        }
        if (nodeKind === JsxOpeningElement || nodeKind === JsxSelfClosingElement) {
            const jsx = node;
            markAccess(jsx.tagName, handled, false);
            const intrinsic = isIdentifier(jsx.tagName) && /^[a-z]/u.test(jsx.tagName.text);
            result.push({ node, operand: jsx.tagName, kind: "jsx", review: true, legacy: !intrinsic });
            continue;
        }
        if (nodeKind === BindingElement && isObjectBindingPattern(node.parent) && !node.dotDotDotToken) {
            const binding = node;
            const operand = binding.propertyName ?? binding.name;
            if (operand && (isIdentifier(operand) || isStringLiteral(operand) || isNumericLiteral(operand))) {
                result.push({
                    node, operand, kind: "reference", review: true, legacy: false,
                    property: { source: node.parent, key: operand.text },
                });
            }
            continue;
        }
        if (callees.has(node) || !isReference(node))
            continue;
        const key = literalKey(node);
        const inType = isPartOfTypeNode(node) || isTypeQueryNode(node.parent) || isImportTypeNode(node.parent);
        result.push({
            node, operand: node, kind: inType ? "type-reference" : "reference", review: !handled.has(node), legacy: true,
            ...(key && isElementAccessExpression(node) ? { property: { source: node.expression, key: key.text } } : {}),
        });
    }
    return result;
}
