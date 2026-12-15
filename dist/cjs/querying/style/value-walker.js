"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectStyleValues = void 0;
/** Purpose: Resolve authored CSS values, selectors, helpers, and unresolved producers. */
const ts_morph_1 = require("ts-morph");
const symbols_1 = require("../symbols");
const branch_walker_1 = require("./branch-walker");
const call_walker_1 = require("./call-walker");
const input_provenance_1 = require("./input-provenance");
const property_metadata_1 = require("./property-metadata");
const value_signature_1 = require("./value-signature");
const visitObject = (node, facts, seen, rootDirectory, bindings, producers, producerTargets, producerOccurrences, selectors) => {
    if (!ts_morph_1.Node.isObjectLiteralExpression(node))
        return;
    const declarationScope = (0, property_metadata_1.scopeOf)(node, rootDirectory);
    for (const property of node.getProperties()) {
        if (ts_morph_1.Node.isSpreadAssignment(property))
            visitStyle(property.getExpression(), facts, seen, rootDirectory, bindings, false, producers, producerTargets, producerOccurrences, selectors);
        else if (ts_morph_1.Node.isShorthandPropertyAssignment(property)) {
            const value = shorthandValueNode(property);
            recordUnknownValue(value, property, facts, rootDirectory);
            facts.properties.push({
                inputs: (0, input_provenance_1.styleInputsOf)(value, bindings, rootDirectory),
                declarationScope,
                line: property.getStartLineNumber(),
                literals: [],
                literalValue: (0, property_metadata_1.literalValueOf)(value),
                name: property.getName(),
                origin: (0, property_metadata_1.originOf)(property, rootDirectory),
                producers,
                producerTargets,
                producerOccurrences,
                selectors,
                value: property.getName(),
                valueSignature: (0, value_signature_1.styleValueSignature)(value, rootDirectory),
            });
        }
        else if (ts_morph_1.Node.isPropertyAssignment(property))
            visitProperty(property, facts, seen, rootDirectory, bindings, producers, producerTargets, producerOccurrences, selectors);
    }
};
const shorthandValueNode = (property) => {
    const name = property.getNameNode();
    const declaration = (0, symbols_1.resolvedSymbol)(property.getValueSymbol())?.getValueDeclaration();
    if (ts_morph_1.Node.isVariableDeclaration(declaration))
        return declaration.getVariableStatement()?.getDeclarationKind() === ts_morph_1.VariableDeclarationKind.Const
            ? declaration.getInitializer() ?? name
            : declaration.getNameNode();
    if (ts_morph_1.Node.isParameterDeclaration(declaration) || ts_morph_1.Node.isBindingElement(declaration))
        return declaration.getNameNode();
    return name;
};
const recordUnknownValue = (node, property, facts, rootDirectory) => {
    if (node === undefined || (0, property_metadata_1.literalValueOf)(node) !== undefined || isStructuredValue(node))
        return;
    facts.unknownValues.push((0, property_metadata_1.originOf)(property, rootDirectory));
};
const isStructuredValue = (node, seen = new Set()) => {
    if (seen.has(node))
        return false;
    seen.add(node);
    if (ts_morph_1.Node.isObjectLiteralExpression(node) || ts_morph_1.Node.isArrayLiteralExpression(node) ||
        ts_morph_1.Node.isArrowFunction(node) || ts_morph_1.Node.isFunctionExpression(node) || ts_morph_1.Node.isFunctionDeclaration(node))
        return true;
    if (ts_morph_1.Node.isParenthesizedExpression(node) || ts_morph_1.Node.isAsExpression(node) ||
        ts_morph_1.Node.isSatisfiesExpression(node) || ts_morph_1.Node.isNonNullExpression(node))
        return isStructuredValue(node.getExpression(), seen);
    if (!ts_morph_1.Node.isIdentifier(node) && !ts_morph_1.Node.isPropertyAccessExpression(node))
        return false;
    return (0, symbols_1.declarationsOf)(node).some((declaration) => {
        if (!ts_morph_1.Node.isVariableDeclaration(declaration) && !ts_morph_1.Node.isPropertyDeclaration(declaration))
            return false;
        const initializer = declaration.getInitializer();
        return initializer !== undefined && isStructuredValue(initializer, seen);
    });
};
const visitProperty = (property, facts, seen, rootDirectory, bindings, producers, producerTargets, producerOccurrences, selectors) => {
    const nameNode = property.getNameNode();
    const initializer = property.getInitializer();
    if (ts_morph_1.Node.isComputedPropertyName(nameNode)) {
        const expression = nameNode.getExpression();
        const computedName = (0, input_provenance_1.staticPropertyName)(expression, rootDirectory);
        if (computedName === undefined)
            facts.unresolved.add(property.getText());
        else if ((0, property_metadata_1.selectorName)(computedName, facts.isSelector))
            visitStyle(property.getInitializerOrThrow(), facts, seen, rootDirectory, bindings, false, producers, producerTargets, producerOccurrences, [...selectors, computedName]);
        else {
            recordUnknownValue(initializer, property, facts, rootDirectory);
            facts.properties.push({
                inputs: (0, input_provenance_1.styleInputsOf)(property.getInitializer(), bindings, rootDirectory),
                declarationScope: (0, property_metadata_1.scopeOf)(property.getParent(), rootDirectory),
                line: property.getStartLineNumber(),
                literals: (0, property_metadata_1.literalsOf)(property.getInitializer()),
                literalValue: (0, property_metadata_1.literalValueOf)(property.getInitializer()),
                name: computedName,
                origin: (0, property_metadata_1.originOf)(property, rootDirectory),
                producers,
                producerTargets,
                producerOccurrences,
                selectors,
                value: property.getInitializer()?.getText() ?? "",
                valueSignature: (0, value_signature_1.styleValueSignature)(property.getInitializer(), rootDirectory),
            });
        }
        return;
    }
    const name = property.getName().replace(/^['"]|['"]$/gu, "");
    if ((0, property_metadata_1.selectorName)(name, facts.isSelector)) {
        if (initializer !== undefined)
            visitStyle(initializer, facts, seen, rootDirectory, bindings, false, producers, producerTargets, producerOccurrences, [...selectors, name]);
        return;
    }
    recordUnknownValue(initializer, property, facts, rootDirectory);
    facts.properties.push({
        inputs: (0, input_provenance_1.styleInputsOf)(initializer, bindings, rootDirectory),
        declarationScope: (0, property_metadata_1.scopeOf)(property.getParent(), rootDirectory),
        line: property.getStartLineNumber(),
        literals: (0, property_metadata_1.literalsOf)(initializer),
        literalValue: (0, property_metadata_1.literalValueOf)(initializer),
        name,
        origin: (0, property_metadata_1.originOf)(property, rootDirectory),
        producers,
        producerTargets,
        producerOccurrences,
        selectors,
        value: initializer?.getText() ?? "",
        valueSignature: (0, value_signature_1.styleValueSignature)(initializer, rootDirectory),
    });
    if (initializer !== undefined) {
        visitObject(initializer, facts, seen, rootDirectory, bindings, producers, producerTargets, producerOccurrences, selectors);
        if (ts_morph_1.Node.isCallExpression(initializer))
            visitStyle(initializer, { calls: facts.calls, isSelector: facts.isSelector, properties: [], unresolved: new Set(), unknownValues: facts.unknownValues }, seen, rootDirectory, bindings, false, producers, producerTargets, producerOccurrences, selectors);
    }
};
const visitStyle = (node, facts, seen, rootDirectory, bindings = new Map(), rootFunction = true, producers = [], producerTargets = [], producerOccurrences = [], selectors = []) => {
    if (seen.has(node))
        return;
    seen.add(node);
    if (ts_morph_1.Node.isObjectLiteralExpression(node))
        visitObject(node, facts, seen, rootDirectory, bindings, producers, producerTargets, producerOccurrences, selectors);
    else if (ts_morph_1.Node.isArrayLiteralExpression(node))
        for (const element of node.getElements())
            visitStyle(element, facts, seen, rootDirectory, bindings, rootFunction, producers, producerTargets, producerOccurrences, selectors);
    else if (ts_morph_1.Node.isCallExpression(node))
        (0, call_walker_1.visitStyleCall)(node, facts, seen, rootDirectory, bindings, producers, producerTargets, producerOccurrences, selectors, visitStyle);
    else if (ts_morph_1.Node.isVariableDeclaration(node)) {
        const initializer = node.getInitializer();
        if (initializer !== undefined)
            visitStyle(initializer, facts, seen, rootDirectory, bindings, rootFunction, producers, producerTargets, producerOccurrences, selectors);
        else
            facts.unresolved.add(node.getText());
    }
    else if (ts_morph_1.Node.isIdentifier(node) || ts_morph_1.Node.isPropertyAccessExpression(node))
        visitReference(node, facts, seen, rootDirectory, bindings, rootFunction, producers, producerTargets, producerOccurrences, selectors);
    else {
        const handled = (0, branch_walker_1.visitStyleBranch)(node, facts, seen, rootDirectory, bindings, rootFunction, producers, producerTargets, producerOccurrences, selectors, visitStyle);
        if (!handled && node.getKind() !== ts_morph_1.SyntaxKind.UndefinedKeyword)
            facts.unresolved.add(node.getText());
    }
    seen.delete(node);
};
const visitReference = (node, facts, seen, rootDirectory, bindings, rootFunction, producers, producerTargets, producerOccurrences, selectors) => {
    const declaration = (0, symbols_1.declarationsOf)(node).at(0);
    const identity = (0, symbols_1.identitiesOf)(node, rootDirectory).at(0);
    if (declaration === undefined)
        facts.unresolved.add(node.getText());
    else {
        const next = identity === undefined ? producers : [...producers, (0, symbols_1.identityKey)(identity)];
        const target = (0, property_metadata_1.originOf)(declaration, rootDirectory);
        const occurrence = (0, property_metadata_1.originOf)(node, rootDirectory);
        if (identity !== undefined)
            facts.calls.add((0, symbols_1.identityKey)(identity));
        visitStyle(declaration, facts, seen, rootDirectory, bindings, rootFunction, next, [...producerTargets, target], [...producerOccurrences, occurrence], selectors);
    }
};
const collectStyleValues = (styles, rootDirectory, isSelector) => {
    const facts = { calls: new Set(), isSelector, properties: [], unresolved: new Set(), unknownValues: [] };
    for (const style of styles)
        visitStyle(style, facts, new Set(), rootDirectory);
    return facts;
};
exports.collectStyleValues = collectStyleValues;
