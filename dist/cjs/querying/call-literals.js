"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectCallLiterals = void 0;
/** Purpose: Collect depth-one string literals from TypeScript call arguments. */
const ts_morph_1 = require("ts-morph");
const source_module_ast_1 = require("./source-module-ast");
const symbol_relations_1 = require("./symbol-relations");
const symbols_1 = require("./symbols");
const stringValueOf = (node) => ts_morph_1.Node.isStringLiteral(node) || ts_morph_1.Node.isNoSubstitutionTemplateLiteral(node) ? node.getLiteralValue() : undefined;
const propertyNameOf = (node) => ts_morph_1.Node.isIdentifier(node) ? node.getText() : ts_morph_1.Node.isStringLiteral(node) ? node.getLiteralValue() : undefined;
const nameOfProperty = (property) => ts_morph_1.Node.isSpreadAssignment(property) ? undefined : propertyNameOf(property.getNameNode());
/** A later spread, computed key or same-named property can replace the value at run time. */
const mayBeOverridden = (name, later) => later.some((property) => ts_morph_1.Node.isSpreadAssignment(property) ||
    ts_morph_1.Node.isComputedPropertyName(property.getNameNode()) || nameOfProperty(property) === name);
const collectCallLiterals = (sourceFiles, rootDirectory, owners, ends = false) => {
    const facts = [];
    for (const file of sourceFiles) {
        const filePath = (0, symbols_1.projectPath)(file, rootDirectory);
        const fileOwner = owners.get(file);
        if (fileOwner === undefined)
            throw new Error(`Missing call literal owner for ${filePath}`);
        (0, symbol_relations_1.walkSymbolNodes)(file, fileOwner, (node) => owners.get(node), (node, owner) => {
            if (!ts_morph_1.Node.isCallExpression(node) && !ts_morph_1.Node.isNewExpression(node))
                return;
            if (ts_morph_1.Node.isCallExpression(node) && node.getExpression().getKind() === ts_morph_1.SyntaxKind.ImportKeyword)
                return;
            const callKind = ts_morph_1.Node.isNewExpression(node) ? "construct" : "call";
            const callLocation = (0, source_module_ast_1.locationOf)(node, ends);
            const callee = (0, symbol_relations_1.operandOf)(node.getExpression()).getText();
            const add = (literal, argument, property) => {
                const value = stringValueOf(literal);
                if (value === undefined)
                    return;
                facts.push({
                    filePath, owner, callKind, callLocation, callee, argument,
                    ...(property === undefined ? {} : { property }), value, location: (0, source_module_ast_1.locationOf)(literal, ends),
                });
            };
            for (const [index, argument] of node.getArguments().entries()) {
                // A spread argument shifts every later position.
                if (ts_morph_1.Node.isSpreadElement(argument))
                    break;
                if (stringValueOf(argument) !== undefined) {
                    add(argument, index);
                    continue;
                }
                if (!ts_morph_1.Node.isObjectLiteralExpression(argument))
                    continue;
                const properties = argument.getProperties();
                for (const [position, property] of properties.entries()) {
                    if (!ts_morph_1.Node.isPropertyAssignment(property))
                        continue;
                    const name = propertyNameOf(property.getNameNode());
                    if (name === undefined || mayBeOverridden(name, properties.slice(position + 1)))
                        continue;
                    const initializer = property.getInitializer();
                    if (initializer !== undefined)
                        add(initializer, index, name);
                }
            }
        });
    }
    return facts;
};
exports.collectCallLiterals = collectCallLiterals;
