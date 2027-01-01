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
exports.legacyRelations = legacyRelations;
/** Purpose: Project source-tree relations from review's declaration and invocation answers. */
const astNs = __importStar(require("typescript7/ast"));
const symbol_observations_1 = require("../symbol-observations");
const declarations_1 = require("./declarations");
const { SyntaxKind, isBindingElement, isConstructSignatureDeclaration, isEnumMember, isIdentifier, isInterfaceDeclaration, isParameterDeclaration, isPropertyAssignment, isSourceFile, isTypeParameterDeclaration, isVariableDeclaration, } = astNs;
const { SuperKeyword } = SyntaxKind;
function legacyRelations(session, index, context) {
    const externalPath = (0, symbol_observations_1.externalPaths)(session);
    const ends = context.includeEndPositions;
    const owners = new Map();
    for (const node of index.declarations.keys()) {
        if ((0, declarations_1.selected)(node, context.includeNestedDeclarations, context.includeSymbolRelations, owners))
            owners.set(node, true);
    }
    const refs = new Map();
    const position = ({ file, line, column, endLine, endColumn }) => ({ filePath: file, line, column, ...(ends ? { endLine, endColumn } : {}) });
    const reference = (node) => {
        if (refs.has(node))
            return refs.get(node);
        const ref = index.declarations.get(node);
        const kind = ref?.kind ?? (0, declarations_1.declarationKind)(node);
        const legacyKind = kind === "constructor" || kind === "method" || kind === "property" || isEnumMember(node)
            ? "member" : kind;
        if (!legacyKind && !isBindingElement(node) && !isParameterDeclaration(node) &&
            !isTypeParameterDeclaration(node) && !isPropertyAssignment(node))
            return undefined;
        const name = ref?.name ?? (0, declarations_1.nameOf)(node) ?? "default";
        const qualified = ref?.qualifiedName ?? (0, declarations_1.qualifiedName)(node, name);
        const span = session.positionOf(node);
        const external = externalPath(node, span.file);
        if (external === null)
            return undefined;
        const target = {
            ...position(span), filePath: external ?? span.file, name,
            ...(legacyKind ? { kind: legacyKind } : {}),
            ...(qualified !== name ? { qualifiedName: qualified } : {}),
        };
        const result = { target, ...(external ? { external: true } : {}) };
        refs.set(node, result);
        return result;
    };
    const source = (node, filePath) => {
        for (let current = node.parent; current && !isSourceFile(current); current = current.parent) {
            if (isVariableDeclaration(current) && !isIdentifier(current.name) && (0, declarations_1.topLevel)(current)) {
                return { ...position(session.positionOf(current)), kind: "variable", name: current.name.getText() };
            }
            if (!owners.has(current) && !(isEnumMember(current) && owners.has(current.parent)))
                continue;
            const owner = reference(current);
            if (owner)
                return owner.target;
        }
        return { filePath, name: "<module>", kind: "module", line: 1, column: 1 };
    };
    const relations = [];
    return {
        relations,
        add(site, span, target) {
            if (!site.legacy || site.kind === "heritage")
                return;
            const operand = site.operand.getText();
            const declaration = target && site.operand.kind === SuperKeyword &&
                isConstructSignatureDeclaration(target) && isInterfaceDeclaration(target.parent)
                ? target.parent : target;
            const ref = declaration ? reference(declaration) : undefined;
            relations.push({
                source: source(site.node, span.file), kind: site.kind, evidence: position(span),
                ...(ends ? { operandText: operand } : {}),
                ...(ref ?? { targetText: operand }),
            });
        },
    };
}
