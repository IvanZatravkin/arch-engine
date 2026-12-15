"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createValueFlowQuery = void 0;
/** Purpose: Trace configured call-result members through local values to syntax consumers. */
const ts_morph_1 = require("ts-morph");
const symbols_1 = require("./symbols");
const value_flow_bindings_1 = require("./value-flow-bindings");
const index_1 = require("./index");
const addConsumption = (facts, origins, consumption) => {
    for (const origin of origins)
        facts.get(origin)?.consumptions.push(consumption);
};
const collectSourceFlows = (source, context, config) => {
    const filePath = (0, symbols_1.projectPath)(source, context.rootDirectory);
    const facts = new Map();
    const calls = new Map();
    for (const call of source.getDescendantsOfKind(ts_morph_1.SyntaxKind.CallExpression))
        config.calls.forEach((selector, selectorIndex) => {
            if (!(0, symbols_1.comesFromPackageExport)(call.getExpression(), selector.origin))
                return;
            const members = calls.get(call.getStart()) ?? new Map();
            for (const member of selector.members) {
                const key = `${String(call.getStart())}:${String(selectorIndex)}:${member}`;
                facts.set(key, {
                    call: { filePath, line: call.getStartLineNumber() },
                    consumptions: [],
                    member,
                    origin: selector.origin,
                });
                const origins = members.get(member) ?? new Set();
                origins.add(key);
                members.set(member, origins);
            }
            calls.set(call.getStart(), members);
        });
    const bindings = { objects: new Map(), values: new Map() };
    (0, value_flow_bindings_1.propagateValueBindings)(source, bindings, calls);
    for (const property of source.getDescendantsOfKind(ts_morph_1.SyntaxKind.PropertyAssignment))
        addConsumption(facts, (0, value_flow_bindings_1.valueOrigins)(property.getInitializer(), bindings, calls), {
            filePath,
            kind: "object-property",
            line: property.getStartLineNumber(),
            name: property.getName().replace(/^['"]|['"]$/gu, ""),
            target: [],
        });
    const elements = [
        ...source.getDescendantsOfKind(ts_morph_1.SyntaxKind.JsxOpeningElement),
        ...source.getDescendantsOfKind(ts_morph_1.SyntaxKind.JsxSelfClosingElement),
    ].sort((left, right) => left.getStart() - right.getStart());
    for (const element of elements) {
        const target = (0, symbols_1.identitiesOf)(element.getTagNameNode(), context.rootDirectory);
        for (const attribute of element.getAttributes()) {
            const initializer = ts_morph_1.Node.isJsxAttribute(attribute)
                ? attribute.getInitializer()
                : undefined;
            const expression = ts_morph_1.Node.isJsxSpreadAttribute(attribute)
                ? attribute.getExpression()
                : ts_morph_1.Node.isJsxExpression(initializer)
                    ? initializer.getExpression()
                    : undefined;
            const properties = expression === undefined
                ? []
                : (0, value_flow_bindings_1.objectProperties)(expression, bindings, calls);
            if (ts_morph_1.Node.isJsxSpreadAttribute(attribute)) {
                for (const property of properties)
                    addConsumption(facts, property.origins, {
                        filePath, kind: "jsx-attribute", line: attribute.getStartLineNumber(), name: property.name, target,
                    });
                continue;
            }
            if (!ts_morph_1.Node.isJsxAttribute(attribute))
                continue;
            const name = attribute.getNameNode().getText();
            addConsumption(facts, (0, value_flow_bindings_1.valueOrigins)(expression, bindings, calls), {
                filePath, kind: "jsx-attribute", line: attribute.getStartLineNumber(), name, target,
            });
            if (config.styleAttributes?.includes(name) === true)
                for (const property of properties)
                    addConsumption(facts, property.origins, {
                        filePath, kind: "style-property", line: attribute.getStartLineNumber(), name: property.name, target,
                    });
        }
    }
    return [...facts.values()].map((fact) => ({ ...fact, consumptions: [...new Map(fact.consumptions.map((item) => [JSON.stringify(item), item])).values()] }));
};
const createValueFlowQuery = (config) => {
    if (config.id.trim().length === 0 || config.calls.length === 0)
        throw new Error("Value-flow query must declare an id and call selectors.");
    if (config.calls.some(({ members, origin }) => members.length === 0 || members.some((member) => member.trim().length === 0) ||
        origin.packageName.trim().length === 0 || origin.exportName.trim().length === 0))
        throw new Error("Value-flow call selectors must declare package, export, and member names.");
    if (config.styleAttributes?.some((name) => name.trim().length === 0) === true)
        throw new Error("Value-flow style attribute names must be non-empty.");
    const key = (0, index_1.defineFactKey)(config.id);
    return {
        key,
        collect: (context) => {
            const production = new Set(context.sourceModules
                .filter(({ kind }) => (0, index_1.isRuntimeModule)(kind)).map(({ filePath }) => filePath));
            return (0, index_1.requireQueryProject)(context).getSourceFiles().flatMap((source) => production.has((0, symbols_1.projectPath)(source, context.rootDirectory))
                ? collectSourceFlows(source, context, config)
                : []);
        },
    };
};
exports.createValueFlowQuery = createValueFlowQuery;
