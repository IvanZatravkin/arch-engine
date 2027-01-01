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
exports.projectReviewTree = void 0;
/** Purpose: Project source-tree facts from the same syntax and final bindings as the review evidence. */
const astNs = __importStar(require("typescript7/ast"));
const declarations_1 = require("./ts7-evidence/declarations");
const origins_1 = require("./ts7-evidence/origins");
const ts7_session_expressions_1 = require("./ts7-session-expressions");
const { SyntaxKind, isCallExpression, isClassLikeDeclaration, isEnumMember, isExportDeclaration, isExpressionStatement, isIdentifier, isImportDeclaration, isNewExpression, isSourceFile, isStringLiteral, isVariableDeclaration, } = astNs;
const { AbstractKeyword, ExtendsKeyword } = SyntaxKind;
const key = (ref) => `${ref.file}\0${ref.start}\0${ref.kind}`;
const exportBindings = (evidence) => {
    const declarations = new Map(evidence.declarations.map((item) => [key(item.ref), item]));
    const local = new Map();
    const exports = [];
    const seen = new Set();
    for (const { file, exports: bindings } of evidence.modules) {
        for (const { name, target, location, typeOnly } of bindings) {
            const derived = target && declarations.get(key(target));
            if (target?.file === file) {
                const id = key(target);
                local.set(id, (local.get(id) ?? new Set()).add(name));
            }
            const at = location ?? derived?.location;
            if (!at)
                continue;
            const id = JSON.stringify([file, name, target?.file, target?.name]);
            if (seen.has(id))
                continue;
            seen.add(id);
            exports.push({
                sourceFile: file, exportedName: name, target: target && (0, origins_1.toDeclarationRef)(target),
                kind: target?.file === file ? "local" : "re-export",
                typeOnly: typeOnly || target?.kind === "type" || target?.kind === "interface",
                line: at.line, column: at.column,
            });
        }
    }
    return { declarations, local, exports };
};
const isPassThrough = (node) => isExportDeclaration(node) || isImportDeclaration(node) ||
    (isExpressionStatement(node) && isStringLiteral(node.expression));
const projectReviewTree = (context, session, inputs, review) => {
    const { declarations, local, exports } = exportBindings(review.typescriptEvidence);
    const resolution = (0, origins_1.createSiteResolution)(review.index, review.sites, review.answers, review.dynamic);
    const classes = [];
    const inheritance = [];
    const groups = new Map();
    const owners = new Map();
    const variables = [];
    const calls = [];
    for (const node of review.nodes) {
        if (isSourceFile(node)) {
            const filePath = session.pathOf(node);
            groups.set(filePath, []);
            owners.set(node, { filePath, kind: "module", name: "<module>", line: 1, column: 1 });
            continue;
        }
        if (context.includeSymbolRelations && (isCallExpression(node) || isNewExpression(node)))
            calls.push(node);
        // A binding pattern owns syntax (including its initializer), but it is
        // not a named declaration that can prove the identity of any of its bindings.
        const pattern = isVariableDeclaration(node) && !isIdentifier(node.name) && (0, declarations_1.topLevel)(node) ? node : undefined;
        if (!pattern && !(0, declarations_1.selected)(node, context.includeNestedDeclarations, context.includeSymbolRelations, owners))
            continue;
        const ref = review.declarationAt(node);
        const span = session.positionOf(node);
        const { file: filePath, line, column, endLine, endColumn } = span;
        const member = isEnumMember(node) ? node.name.getText() : undefined;
        const name = ref?.name ?? member ?? pattern?.name.getText();
        if (name === undefined)
            continue;
        const qualifiedName = ref?.qualifiedName ?? (pattern ? name : `${owners.get(node.parent).name}.${name}`);
        const owner = {
            filePath, name, kind: ref ? (0, origins_1.sourceKindOf)(ref.kind) : pattern ? "variable" : "member",
            ...(qualifiedName === name ? {} : { qualifiedName }), line, column,
            ...(context.includeEndPositions ? { endLine, endColumn } : {}),
        };
        owners.set(node, owner);
        const names = ref && local.get(key(ref));
        const exported = names !== undefined;
        const signature = pattern ? pattern.name.getText() : ref && declarations.get(key(ref))?.signature;
        groups.get(filePath).push({
            ...owner, exported, defaultExport: names?.has("default") ?? false,
            ...(context.includeDeclarationSignatures ? { signature: signature ?? node.getText() } : {}),
        });
        if (isVariableDeclaration(node))
            variables.push(node);
        if (isClassLikeDeclaration(node) && ref) {
            const derived = (0, origins_1.toDeclarationRef)(ref);
            classes.push({
                filePath, name, ...(qualifiedName === name ? {} : { qualifiedName }), line, column, exported,
                abstract: node.getModifiers()?.some(({ kind }) => kind === AbstractKeyword) ?? false,
            });
            for (const clause of node.heritageClauses ?? []) {
                const kind = clause.token === ExtendsKeyword ? "extends" : "implements";
                if (kind === "implements" && !context.includeHeritageKinds)
                    continue;
                for (const element of clause.types) {
                    const at = session.positionOf(element);
                    const resolved = (0, origins_1.resolvedTarget)(element, resolution);
                    const target = resolved && session.declarationAt(resolved);
                    inheritance.push({
                        derived, base: target && (0, origins_1.toDeclarationRef)(target), baseText: element.getText(), resolved: target !== undefined,
                        line: at.line, column: at.column, ...(context.includeHeritageKinds ? { kind } : {}),
                    });
                }
            }
        }
    }
    const modules = inputs.map((input) => {
        const source = session.sourceFor(input.filePath);
        const entries = groups.get(input.filePath);
        if (context.includeSymbolRelations) {
            entries.push({ ...owners.get(source), kind: "module", exported: false, defaultExport: false });
        }
        return {
            ...input,
            ast: {
                declarations: entries, exportedDeclarations: entries.filter(({ exported }) => exported),
                passThrough: source.statements.every(isPassThrough),
            },
        };
    });
    return {
        modules, declarations: modules.flatMap(({ ast }) => ast.declarations), classes, inheritance, exports,
        objectMaps: (0, ts7_session_expressions_1.objectMapsOf)(session, variables, resolution, (node) => {
            const ref = session.declarationAt(node);
            return ref && { filePath: ref.file, name: ref.name, exported: local.has(key(ref)) };
        }, (node) => {
            const ref = session.declarationAt(node);
            return ref && (0, origins_1.toDeclarationRef)(ref);
        }, session.positionOf),
        ...(context.includeSymbolRelations ? {
            symbolRelations: review.symbolRelations,
            callLiterals: (0, ts7_session_expressions_1.callLiteralsOf)(session, calls, owners, context.includeEndPositions),
        } : {}),
    };
};
exports.projectReviewTree = projectReviewTree;
