"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.visitStyleBranch = void 0;
/** Purpose: Traverse function, conditional, and transparent style expression branches. */
const ts_morph_1 = require("ts-morph");
const input_provenance_1 = require("./input-provenance");
const visitFunctionBody = (node, facts, seen, rootDirectory, bindings, rootFunction, producers, producerTargets, producerOccurrences, selectors, visit) => {
    if (!ts_morph_1.Node.isArrowFunction(node) &&
        !ts_morph_1.Node.isFunctionDeclaration(node) &&
        !ts_morph_1.Node.isFunctionExpression(node))
        return false;
    const scopedBindings = rootFunction ? (0, input_provenance_1.rootStyleBindings)(node, bindings, rootDirectory) : bindings;
    const body = node.getBody();
    if (body === undefined)
        facts.unresolved.add(node.getText());
    if (body !== undefined && !ts_morph_1.Node.isBlock(body))
        visit(body, facts, seen, rootDirectory, scopedBindings, false, producers, producerTargets, producerOccurrences, selectors);
    else
        for (const returned of body?.getDescendantsOfKind(ts_morph_1.SyntaxKind.ReturnStatement) ?? []) {
            const expression = returned.getExpression();
            if (expression !== undefined)
                visit(expression, facts, seen, rootDirectory, scopedBindings, false, producers, producerTargets, producerOccurrences, selectors);
        }
    return true;
};
const visitStyleBranch = (node, facts, seen, rootDirectory, bindings, rootFunction, producers, producerTargets, producerOccurrences, selectors, visit) => {
    if (visitFunctionBody(node, facts, seen, rootDirectory, bindings, rootFunction, producers, producerTargets, producerOccurrences, selectors, visit))
        return true;
    if (ts_morph_1.Node.isConditionalExpression(node)) {
        visit(node.getWhenTrue(), facts, seen, rootDirectory, bindings, false, producers, producerTargets, producerOccurrences, selectors);
        visit(node.getWhenFalse(), facts, seen, rootDirectory, bindings, false, producers, producerTargets, producerOccurrences, selectors);
        return true;
    }
    if (!ts_morph_1.Node.isParenthesizedExpression(node) &&
        !ts_morph_1.Node.isAsExpression(node) &&
        !ts_morph_1.Node.isSatisfiesExpression(node))
        return false;
    visit(node.getExpression(), facts, seen, rootDirectory, bindings, rootFunction, producers, producerTargets, producerOccurrences, selectors);
    return true;
};
exports.visitStyleBranch = visitStyleBranch;
