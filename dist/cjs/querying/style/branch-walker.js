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
exports.visitStyleBranch = visitStyleBranch;
/** Purpose: Traverse function, conditional, and transparent style expression branches. */
const ast = __importStar(require("typescript7/ast"));
const input_provenance_1 = require("./input-provenance");
function visitStyleBranch(node, path, visit) {
    if (ast.isArrowFunction(node) || ast.isFunctionDeclaration(node) || ast.isFunctionExpression(node)) {
        const { body } = node;
        if (!body) {
            path.facts.unresolved.add(node.getText());
            return true;
        }
        const bindings = path.rootFunction ? (0, input_provenance_1.rootStyleBindings)(node, path.bindings, path.lookup) : path.bindings;
        const branch = { ...path, bindings, rootFunction: false };
        if (!ast.isBlock(body))
            visit(body, branch);
        else {
            const returns = (child) => {
                if (ast.isFunctionLikeDeclaration(child))
                    return;
                if (ast.isReturnStatement(child) && child.expression)
                    visit(child.expression, branch);
                else
                    child.forEachChild(returns);
            };
            body.forEachChild(returns);
        }
        return true;
    }
    if (ast.isConditionalExpression(node)) {
        const branch = { ...path, rootFunction: false };
        visit(node.whenTrue, branch);
        visit(node.whenFalse, branch);
        return true;
    }
    if (ast.isTemplateExpression(node)) {
        for (const span of node.templateSpans)
            visit(span.expression, path);
        // Raw CSS is outside the object-property walk even when an interpolation is known.
        path.facts.unresolved.add(node.getText());
        return true;
    }
    if (ast.isParenthesizedExpression(node) || ast.isAsExpression(node) || ast.isSatisfiesExpression(node)) {
        visit(node.expression, path);
        return true;
    }
    return false;
}
