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
exports.createValueFlowQuery = void 0;
/** Purpose: Trace configured call-result members through local values to syntax consumers. */
const ast = __importStar(require("typescript7/ast"));
const index_1 = require("./index");
const legacy_position_1 = require("./legacy-position");
const ts7_session_syntax_1 = require("./ts7-session-syntax");
const ts7_symbols_1 = require("./ts7-symbols");
const value_flow_bindings_1 = require("./value-flow-bindings");
const addConsumption = (facts, origins, consumption) => {
    for (const origin of origins)
        facts.get(origin)?.consumptions.push(consumption);
};
const collectSourceFlows = (source, session, context, config) => {
    const { calls: callNodes, elements, identifiers, properties, shorthands, variables } = (0, value_flow_bindings_1.collectSourceNodes)(source);
    if (callNodes.length === 0)
        return [];
    (0, ts7_symbols_1.primeSymbols)(session, callNodes.map(({ expression }) => expression));
    const filePath = (0, ts7_symbols_1.projectPath)(source, context.rootDirectory, session);
    const facts = new Map();
    const calls = new Map();
    for (const call of callNodes)
        config.calls.forEach((selector, selectorIndex) => {
            if (!(0, ts7_symbols_1.comesFromPackageExport)(session, call.expression, selector.origin))
                return;
            const start = call.getStart(source);
            const members = calls.get(start) ?? new Map();
            for (const member of selector.members) {
                const key = `${String(start)}:${String(selectorIndex)}:${member}`;
                facts.set(key, {
                    call: { filePath, line: (0, legacy_position_1.legacyPosition)(call).line },
                    consumptions: [],
                    member,
                    origin: selector.origin,
                });
                const origins = members.get(member) ?? new Set();
                origins.add(key);
                members.set(member, origins);
            }
            calls.set(start, members);
        });
    if (calls.size === 0)
        return [];
    const bindings = (0, value_flow_bindings_1.createValueBindings)(session, source, identifiers, shorthands);
    (0, value_flow_bindings_1.propagateValueBindings)(variables, bindings, calls);
    for (const property of properties) {
        const expression = ast.isShorthandPropertyAssignment(property)
            ? property.name
            : property.initializer;
        addConsumption(facts, (0, value_flow_bindings_1.valueOrigins)(expression, bindings, calls), {
            filePath,
            kind: "object-property",
            line: (0, legacy_position_1.legacyPosition)(property).line,
            name: (0, value_flow_bindings_1.propertyName)(property),
            target: [],
        });
    }
    elements.sort((left, right) => left.getStart(source) - right.getStart(source));
    if (elements.length > 0)
        (0, ts7_symbols_1.primeSymbols)(session, elements.map(({ tagName }) => tagName));
    for (const element of elements) {
        const target = (0, ts7_symbols_1.identitiesOf)(session, element.tagName, context.rootDirectory);
        for (const attribute of element.attributes.properties) {
            const initializer = ast.isJsxAttribute(attribute) ? attribute.initializer : undefined;
            const expression = ast.isJsxSpreadAttribute(attribute)
                ? attribute.expression
                : initializer && ast.isJsxExpression(initializer)
                    ? initializer.expression
                    : undefined;
            const props = expression === undefined
                ? []
                : (0, value_flow_bindings_1.objectProperties)(expression, bindings, calls);
            if (ast.isJsxSpreadAttribute(attribute)) {
                for (const property of props)
                    addConsumption(facts, property.origins, {
                        filePath, kind: "jsx-attribute", line: (0, legacy_position_1.legacyPosition)(attribute).line, name: property.name, target,
                    });
                continue;
            }
            if (!ast.isJsxAttribute(attribute))
                continue;
            const name = attribute.name.getText();
            addConsumption(facts, (0, value_flow_bindings_1.valueOrigins)(expression, bindings, calls), {
                filePath, kind: "jsx-attribute", line: (0, legacy_position_1.legacyPosition)(attribute).line, name, target,
            });
            if (config.styleAttributes?.includes(name) === true)
                for (const property of props)
                    addConsumption(facts, property.origins, {
                        filePath, kind: "style-property", line: (0, legacy_position_1.legacyPosition)(attribute).line, name: property.name, target,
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
            const session = (0, index_1.requireQuerySession)(context);
            const production = new Set(context.sourceModules
                .filter(({ kind }) => (0, index_1.isRuntimeModule)(kind)).map(({ filePath }) => filePath));
            return [...production].flatMap((filePath) => {
                if (!/\.[cm]?[jt]sx?$/iu.test(filePath))
                    return [];
                const source = (0, ts7_session_syntax_1.selectedSource)(session, filePath);
                if (!(0, ts7_session_syntax_1.isChecked)(session, source))
                    return [];
                return collectSourceFlows(source, session, context, config);
            });
        },
    };
};
exports.createValueFlowQuery = createValueFlowQuery;
