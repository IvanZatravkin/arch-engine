"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.visitStyleCall = void 0;
/** Purpose: Resolve style helper calls and finite recipe-map branches. */
const ts_morph_1 = require("ts-morph");
const symbols_1 = require("../symbols");
const input_provenance_1 = require("./input-provenance");
const property_metadata_1 = require("./property-metadata");
const visitRecipeMap = (call, expression, facts, seen, rootDirectory, bindings, producers, producerTargets, producerOccurrences, selectors, visit) => {
    const declaration = (0, symbols_1.declarationsOf)(expression.getExpression()).find(ts_morph_1.Node.isVariableDeclaration);
    let initializer = declaration?.getInitializer();
    while (initializer !== undefined &&
        (ts_morph_1.Node.isAsExpression(initializer) ||
            ts_morph_1.Node.isParenthesizedExpression(initializer) ||
            ts_morph_1.Node.isSatisfiesExpression(initializer)))
        initializer = initializer.getExpression();
    if (!ts_morph_1.Node.isObjectLiteralExpression(initializer)) {
        facts.unresolved.add(expression.getText());
        return;
    }
    for (const property of initializer.getProperties())
        if (ts_morph_1.Node.isPropertyAssignment(property)) {
            const value = property.getInitializer();
            if (value !== undefined)
                visit(value, facts, seen, rootDirectory, bindings, false, producers, declaration === undefined ? producerTargets : [...producerTargets, (0, property_metadata_1.originOf)(declaration, rootDirectory)], [...producerOccurrences, (0, property_metadata_1.originOf)(call, rootDirectory)], selectors);
        }
};
const visitStyleCall = (node, facts, seen, rootDirectory, bindings, producers, producerTargets, producerOccurrences, selectors, visit) => {
    const expression = node.getExpression();
    const declaration = (0, symbols_1.declarationsOf)(expression).find((candidate) => ts_morph_1.Node.isFunctionDeclaration(candidate) || ts_morph_1.Node.isVariableDeclaration(candidate));
    const identity = (0, symbols_1.identitiesOf)(expression, rootDirectory).at(0);
    if (declaration !== undefined && identity !== undefined) {
        const key = (0, symbols_1.identityKey)(identity);
        facts.calls.add(key);
        visit(declaration, facts, seen, rootDirectory, (0, input_provenance_1.calledStyleBindings)(declaration, node, bindings, rootDirectory), false, [...producers, key], [...producerTargets, (0, property_metadata_1.originOf)(declaration, rootDirectory)], [...producerOccurrences, (0, property_metadata_1.originOf)(node, rootDirectory)], selectors);
    }
    else if (ts_morph_1.Node.isElementAccessExpression(expression))
        visitRecipeMap(node, expression, facts, seen, rootDirectory, bindings, producers, producerTargets, producerOccurrences, selectors, visit);
    else if (ts_morph_1.Node.isCallExpression(expression))
        visit(expression, facts, seen, rootDirectory, bindings, false, producers, producerTargets, producerOccurrences, selectors);
    else
        facts.unresolved.add(node.getText());
};
exports.visitStyleCall = visitStyleCall;
