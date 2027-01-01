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
exports.collectRelations = collectRelations;
/** Purpose: Project the same checked origins to review evidence, source relations and dynamic boundaries. */
const node_module_1 = require("node:module");
const astNs = __importStar(require("typescript7/ast"));
const symbol_observations_1 = require("../symbol-observations");
const ts7_resolution_targets_1 = require("../ts7-resolution-targets");
const declarations_1 = require("./declarations");
const legacy_relations_1 = require("./legacy-relations");
const modules_1 = require("./modules");
const origins_1 = require("./origins");
const sites_1 = require("./sites");
const { SyntaxKind, isBindingElement, isCallOrNewExpression, isIdentifier, isMetaProperty, isNewExpression, isPropertyAccessExpression, isShorthandPropertyAssignment, isStringLiteralLikeNode, } = astNs;
const { ImportKeyword } = SyntaxKind;
function literalFor(answers, operand) {
    for (const declaration of answers.declarations(answers.symbols.get(operand))) {
        const literal = (0, modules_1.importLiteral)(declaration);
        if (literal)
            return literal;
    }
    return undefined;
}
function packageOf(session, answers, operand, target) {
    if (target) {
        const source = target.getSourceFile();
        if (session.isLibrary(source))
            return undefined;
        const installed = (0, symbol_observations_1.installedPath)(session, source);
        return installed ? (0, ts7_resolution_targets_1.packageNameOf)(installed) : undefined;
    }
    const specifier = literalFor(answers, operand)?.text;
    return specifier && !/^[./#]/u.test(specifier) && !(0, node_module_1.isBuiltin)(specifier) ? (0, ts7_resolution_targets_1.packageNameOf)(specifier) : undefined;
}
function routeFor(session, answers, sources, operand, target) {
    if (!target || !sources.has(target.getSourceFile()))
        return undefined;
    const implementationFile = session.pathOf(target.getSourceFile());
    if (operand.getSourceFile() === target.getSourceFile())
        return { specifier: "", implementationFile, via: "local" };
    const literal = literalFor(answers, (0, sites_1.accessRoot)(operand));
    if (!literal)
        return { specifier: "", implementationFile, via: "unknown" };
    const entryFile = session.resolutionOf(literal).file;
    return {
        specifier: literal.text, ...(entryFile ? { entryFile } : {}), implementationFile,
        via: !entryFile ? "unknown" : entryFile === implementationFile ? "direct" : "reexport",
    };
}
function workerEntry(node, answers, sources) {
    if (!isNewExpression(node) || !isIdentifier(node.expression))
        return null;
    const url = node.arguments?.[0];
    if (!url || !isNewExpression(url) || !isIdentifier(url.expression) ||
        url.expression.text !== "URL" || url.arguments?.length !== 2)
        return null;
    const captured = (identifier) => answers.declarations(answers.symbols.get(identifier))
        .some((declaration) => sources.has(declaration.getSourceFile()));
    if (captured(node.expression) || captured(url.expression))
        return null;
    const [literal, base] = url.arguments;
    if (!literal || !isStringLiteralLikeNode(literal) || !base || !isPropertyAccessExpression(base) ||
        base.name.getText() !== "url" || !isMetaProperty(base.expression) ||
        base.expression.keywordToken !== ImportKeyword)
        return null;
    return /^\.{1,2}\/[^\\?#]+$/u.test(literal.text) ? { specifier: literal.text } : null;
}
const boundary = /(?:\.|^)(?:postMessage|addEventListener|emit|dispatch|subscribe|autorun|reaction|observe|Worker|SharedWorker)$/u;
const key = ({ file, start }) => `${file}\0${start}`;
function collectRelations(session, index, sites, answers, modules, fingerprint, context) {
    const sources = new Set(index.sources);
    const components = new Set(index.jsxOwners);
    const moduleKeys = new Set(modules.observations.map(({ span }) => key(span)));
    const dynamic = (0, origins_1.dynamicCalls)(session, sites);
    const legacy = (0, legacy_relations_1.legacyRelations)(session, index, context);
    const symbolSites = [];
    const dynamicBoundaries = [];
    for (const site of sites) {
        const { node, kind } = site;
        const span = session.positionOf(node);
        const origin = (0, origins_1.originFor)(site, answers, index, dynamic.get(site));
        legacy.add(site, span, origin.target);
        // A call consumes its access chain, but each ambiguous prefix is a separate unresolved reference.
        if (!site.review && (!origin.reason || origin.target))
            continue;
        if (isCallOrNewExpression(node)) {
            const label = node.expression.getText();
            if (boundary.test(label)) {
                const worker = label === "Worker" || label === "SharedWorker";
                const owner = (0, declarations_1.ownerOf)(index, node);
                dynamicBoundaries.push({
                    span, label, ...(owner ? { owner } : {}),
                    ...(worker ? { workerEntry: workerEntry(node, answers, sources) } : {}),
                });
            }
        }
        const operand = site.operand.getText();
        const requireCall = kind === "call" && operand === "require";
        if (requireCall && moduleKeys.has(key(span)))
            continue;
        const owner = (0, declarations_1.ownerOf)(index, node, "symbol");
        const target = index.declarationAt(origin.target);
        if (kind === "jsx" && origin.target && target)
            components.add(origin.target);
        const externalPackage = packageOf(session, answers, site.operand, origin.target);
        // An untyped destructure or shorthand still declares a local binding or property.
        // This proves the route to the declaration only, never the identity of its value.
        const local = !origin.reason && !externalPackage && (isShorthandPropertyAssignment(node) ||
            (isBindingElement(node) && node.name === site.operand));
        const route = routeFor(session, answers, sources, site.operand, origin.target ?? (local ? node : undefined));
        symbolSites.push({
            span, kind, operand, text: node.getText(), fingerprint: fingerprint(node),
            ...(owner ? { owner } : {}), ...(target ? { target } : {}),
            ...(origin.selected ? { selectedSignature: session.positionOf(origin.selected) } : {}),
            ...(origin.candidates ? { candidates: origin.candidates.map(session.positionOf) } : {}),
            ...(origin.reason ? { reason: origin.reason } : {}),
            ...(requireCall && modules.shadowedRequires.has(key(span)) ? { requireIsShadowed: true } : {}),
            ...(externalPackage ? { externalPackage } : {}), ...(route ? { route } : {}),
        });
    }
    return { symbolSites, dynamicBoundaries, components, symbolRelations: legacy.relations, dynamic };
}
