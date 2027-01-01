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
exports.collectOrdinaryTree = collectOrdinaryTree;
/** Purpose: Project ordinary TypeScript facts without collecting review sites or rendering signatures. */
const ast = __importStar(require("typescript7/ast"));
const declarations_1 = require("./ts7-evidence/declarations");
const exports_1 = require("./ts7-evidence/exports");
const origins_1 = require("./ts7-evidence/origins");
const semantics_1 = require("./ts7-evidence/semantics");
const sites_1 = require("./ts7-evidence/sites");
const ts7_ordinary_ast_1 = require("./ts7-ordinary-ast");
const ts7_session_1 = require("./ts7-session");
const ts7_session_expressions_1 = require("./ts7-session-expressions");
const ts7_session_syntax_1 = require("./ts7-session-syntax");
// A selected JS file outside the program can show its own explicit export syntax.
// Its identifiers cannot be used as evidence of a resolved import.
function syntaxExports(nodes, entries) {
    for (const declaration of nodes) {
        const statement = ast.isVariableDeclaration(declaration) ? declaration.parent.parent : declaration;
        const modifiers = statement.getModifiers();
        if (!modifiers?.some(({ kind }) => kind === ast.SyntaxKind.ExportKeyword))
            continue;
        if (ast.isVariableDeclaration(declaration) && !ast.isIdentifier(declaration.name)) {
            const visit = (pattern) => {
                if (ast.isIdentifier(pattern))
                    entries.push({ name: pattern.text, node: pattern, typeOnly: false });
                else
                    for (const element of pattern.elements)
                        if (element.name)
                            visit(element.name);
            };
            visit(declaration.name);
            continue;
        }
        const name = modifiers.some(({ kind }) => kind === ast.SyntaxKind.DefaultKeyword)
            ? "default" : (0, ts7_ordinary_ast_1.declarationName)(declaration);
        if (name)
            entries.push({ name, declaration, node: declaration, typeOnly: false });
    }
}
function addExports(source, file, entries, reference, exported, exports) {
    // The ordinary format follows the functions-first binder order. Use the export site
    // so aliases of functions retain their position, and keep merged symbols together.
    const hoisted = new Set();
    for (const { name, node } of entries) {
        if (ast.isFunctionDeclaration(node) && node.parent === source)
            hoisted.add(name);
    }
    if (hoisted.size)
        entries.sort((a, b) => Number(hoisted.has(b.name)) - Number(hoisted.has(a.name)));
    const seen = new Set();
    for (const { name: exportedName, declaration, node, typeOnly } of entries) {
        if (declaration?.getSourceFile() === source) {
            exported.set(declaration, (exported.get(declaration) ?? new Set()).add(exportedName));
        }
        const target = declaration && reference(declaration);
        const key = JSON.stringify([exportedName, target?.filePath, target?.name]);
        if (seen.has(key))
            continue;
        seen.add(key);
        const { column, line } = (0, ts7_ordinary_ast_1.locationOf)(declaration ?? node);
        exports.push({
            column, exportedName, kind: target?.filePath === file ? "local" : "re-export",
            line, sourceFile: file, target, typeOnly,
        });
    }
}
function collectOrdinaryTree(context, session, inputs) {
    const sourceFiles = new Map();
    const paths = new Map();
    const declarations = new Map();
    const checked = [];
    const nested = (node) => {
        if ((ast.isClassLikeDeclaration(node) || ast.isFunctionDeclaration(node) ||
            ast.isFunctionExpression(node)) && !(0, declarations_1.topLevel)(node))
            declarations.get(node.getSourceFile()).push(node);
    };
    for (const { absolutePath, filePath } of inputs) {
        const source = (0, ts7_session_syntax_1.selectedSource)(session, filePath);
        sourceFiles.set(absolutePath, source);
        paths.set(source, filePath);
        declarations.set(source, (0, ts7_ordinary_ast_1.topDeclarations)(source));
        if ((0, ts7_session_syntax_1.isChecked)(session, source))
            checked.push(filePath);
        else if (context.includeNestedDeclarations) {
            const visit = (node) => { nested(node); node.forEachChild(visit); };
            source.forEachChild(visit);
        }
    }
    const index = (0, declarations_1.collectIndex)(session, checked);
    (0, ts7_session_1.bindSessionDeclarations)(session, index.declarationAt);
    if (context.includeNestedDeclarations)
        index.nodes.forEach(nested);
    const variables = [...declarations.values()].flat().filter(ast.isVariableDeclaration);
    const { entryNodes, freezeCalls } = (0, ts7_session_expressions_1.objectMapNodes)(variables);
    const sites = (0, sites_1.planSites)(index.nodes).filter((site) => site.kind === "heritage" || entryNodes.has(site.node) || freezeCalls.has(site.node));
    const answers = (0, semantics_1.querySites)(session, index, sites);
    const resolution = (0, origins_1.createSiteResolution)(index, sites, answers, (0, origins_1.dynamicCalls)(session, sites));
    const indexedReference = (node) => {
        const ref = index.declarationAt(node);
        return ref && (0, origins_1.toDeclarationRef)(ref);
    };
    const reference = (node) => {
        const filePath = paths.get(node.getSourceFile());
        if (!filePath || ast.isBindingElement(node))
            return undefined;
        if (!context.includeNestedDeclarations && (ast.isClassExpression(node) || ast.isFunctionExpression(node))) {
            return { filePath, kind: undefined, name: "default" };
        }
        const kind = (0, ts7_ordinary_ast_1.declarationKind)(node);
        const qualifiedName = context.includeNestedDeclarations && (kind === "class" || kind === "function")
            ? (0, ts7_ordinary_ast_1.qualifiedNameOf)(node) : undefined;
        return { filePath, kind, name: (0, ts7_ordinary_ast_1.declarationName)(node) ?? "default",
            ...(qualifiedName === undefined ? {} : { qualifiedName }) };
    };
    const relationOwners = context.includeSymbolRelations ? new Map() : undefined;
    const exported = new Map();
    const exports = [];
    const classes = [];
    const clauses = [];
    const modules = inputs.map((input) => {
        const source = sourceFiles.get(input.absolutePath);
        const nodes = declarations.get(source);
        const entries = (0, exports_1.exportsOf)(session, source, answers);
        if (!(0, ts7_session_syntax_1.isChecked)(session, source))
            syntaxExports(nodes.filter(declarations_1.topLevel), entries);
        addExports(source, input.filePath, entries, reference, exported, exports);
        const ordered = nodes.filter(ast.isClassLikeDeclaration).sort((a, b) => a.getStart() - b.getStart());
        for (const owner of ordered) {
            const derived = reference(owner);
            const { name, qualifiedName } = derived;
            const { column, line } = (0, ts7_ordinary_ast_1.locationOf)(owner);
            classes.push({
                abstract: owner.getModifiers()?.some(({ kind }) => kind === ast.SyntaxKind.AbstractKeyword) ?? false,
                column, exported: exported.has(owner), filePath: input.filePath, line, name,
                ...(qualifiedName === undefined ? {} : { qualifiedName }),
            });
            for (const clause of owner.heritageClauses ?? []) {
                const kind = clause.token === ast.SyntaxKind.ExtendsKeyword ? "extends" : "implements";
                if (kind === "implements" && !context.includeHeritageKinds)
                    continue;
                for (const element of clause.types)
                    clauses.push({ kind, derived, element });
            }
        }
        return { ...input, ast: (0, ts7_ordinary_ast_1.sourceModuleAst)(source, input.filePath, context, nodes, exported, relationOwners) };
    });
    const inheritance = clauses.map(({ derived, kind, element }) => {
        const target = (0, origins_1.resolvedTarget)(element, resolution);
        const base = target && indexedReference(target);
        const { line, column } = (0, ts7_ordinary_ast_1.locationOf)(element);
        return {
            ...(context.includeHeritageKinds ? { kind } : {}),
            base, baseText: element.getText(), column, derived, line, resolved: base !== undefined,
        };
    });
    return {
        modules, classes, exports, sourceFiles, relationOwners, inheritance,
        objectMaps: (0, ts7_session_expressions_1.objectMapsOf)(session, variables, resolution, (node) => ({
            exported: exported.has(node), filePath: paths.get(node.getSourceFile()), name: node.name.getText(),
        }), indexedReference, ts7_ordinary_ast_1.locationOf),
    };
}
