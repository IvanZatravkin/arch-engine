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
exports.collectSymbolRelations = collectSymbolRelations;
/** Purpose: Read ordinary relation and literal facts from the same ordered native occurrences. */
const ast = __importStar(require("typescript7/ast"));
const symbol_observations_1 = require("./symbol-observations");
const declarations_1 = require("./ts7-evidence/declarations");
const origins_1 = require("./ts7-evidence/origins");
const semantics_1 = require("./ts7-evidence/semantics");
const sites_1 = require("./ts7-evidence/sites");
const ts7_ordinary_ast_1 = require("./ts7-ordinary-ast");
const ts7_session_expressions_1 = require("./ts7-session-expressions");
const ts7_session_syntax_1 = require("./ts7-session-syntax");
function references(session, ends) {
    const externalPath = (0, symbol_observations_1.externalPaths)(session);
    const refs = new Map();
    return (node) => {
        if (refs.has(node))
            return refs.get(node);
        const member = (0, ts7_ordinary_ast_1.memberName)(node);
        const local = ast.isPropertyAssignment(node) || ast.isParameterDeclaration(node) ||
            ast.isBindingElement(node) || ast.isTypeParameterDeclaration(node) ? node.name?.getText() : undefined;
        const name = member ?? (0, ts7_ordinary_ast_1.declarationName)(node) ?? local;
        if (name === undefined)
            return undefined;
        const kind = member === undefined ? (0, ts7_ordinary_ast_1.declarationKind)(node) : "member";
        const qualifiedName = (0, ts7_ordinary_ast_1.qualifiedNameOf)(node, name);
        const file = session.positionOf(node).file;
        const external = externalPath(node, file);
        if (external === null)
            return undefined;
        const target = {
            filePath: external ?? file, name, ...(0, ts7_ordinary_ast_1.locationOf)(node, ends),
            ...(kind === undefined ? {} : { kind }),
            ...(qualifiedName === undefined ? {} : { qualifiedName }),
        };
        const result = external ? { target, external: true } : { target };
        refs.set(node, result);
        return result;
    };
}
function syntaxSites(session, file) {
    const path = session.relative(file.fileName);
    if (!path || (0, ts7_session_syntax_1.selectedSource)(session, path) !== file)
        throw new Error("Syntax belongs to a different query session.");
    const nodes = [];
    const visit = (node) => {
        nodes.push(node);
        node.forEachChild(visit);
    };
    visit(file);
    return (0, sites_1.planSites)(nodes);
}
function collectSymbolRelations(session, sources, owners, ends = false) {
    const files = [...sources];
    const index = (0, declarations_1.collectIndex)(session, files.filter((file) => (0, ts7_session_syntax_1.isChecked)(session, file)).map((file) => session.pathOf(file)));
    const checked = (0, sites_1.planSites)(index.nodes).filter((site) => site.legacy);
    const byFile = new Map(index.sources.map((source) => [source, []]));
    for (const site of checked)
        byFile.get(site.node.getSourceFile()).push(site);
    const answers = (0, semantics_1.querySites)(session, index, checked);
    const dynamic = (0, origins_1.dynamicCalls)(session, checked);
    const reference = references(session, ends);
    function resolve(site) {
        const origin = (0, origins_1.originFor)(site, answers, index, dynamic.get(site));
        if (!origin.target)
            return undefined;
        const symbol = answers.targets.get(site);
        const value = answers.value(symbol);
        const fromValue = value && reference(value);
        if (fromValue)
            return fromValue;
        for (const node of answers.declarations(symbol)) {
            const target = reference(node);
            if (target)
                return target;
        }
        const signature = origin.selected;
        if (!signature)
            return undefined;
        return reference(site.operand.kind === ast.SyntaxKind.SuperKeyword &&
            ast.isConstructSignatureDeclaration(signature) && ast.isInterfaceDeclaration(signature.parent)
            ? signature.parent : signature);
    }
    const symbolRelations = [];
    const calls = [];
    for (const file of files) {
        const typed = byFile.get(file);
        const fileOwner = owners.get(file);
        if (!fileOwner)
            throw new Error(`Missing symbol relation owner for ${file.fileName}`);
        for (const site of typed ?? syntaxSites(session, file)) {
            const { node, kind } = site;
            if (!site.legacy || kind === "heritage")
                continue;
            if (ast.isCallOrNewExpression(node))
                calls.push(node);
            let scope = node.parent;
            while (scope && !owners.has(scope))
                scope = scope.parent;
            const operand = site.operand.getText();
            const target = typed && resolve(site);
            symbolRelations.push({
                source: owners.get(scope) ?? fileOwner, kind, evidence: { filePath: fileOwner.filePath, ...(0, ts7_ordinary_ast_1.locationOf)(node, ends) },
                ...(ends ? { operandText: operand } : {}),
                ...(target ?? { targetText: operand }),
            });
        }
    }
    return { symbolRelations, callLiterals: (0, ts7_session_expressions_1.callLiteralsOf)(session, calls, owners, ends, (node) => (0, ts7_ordinary_ast_1.locationOf)(node, ends)) };
}
