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
exports.topDeclarations = exports.qualifiedNameOf = exports.locationOf = exports.endOf = exports.declarationName = exports.memberName = void 0;
exports.declarationKind = declarationKind;
exports.sourceModuleAst = sourceModuleAst;
/** Purpose: Project ordinary declaration facts with their historical ordering, starts and optional ends. */
const ast = __importStar(require("typescript7/ast"));
const legacy_position_1 = require("./legacy-position");
const declarations_1 = require("./ts7-evidence/declarations");
function declarationKind(node) {
    if (ast.isVariableDeclaration(node))
        return "variable";
    const kind = (0, declarations_1.declarationKind)(node);
    return kind === "method" || kind === "property" || kind === "constructor" ? "member" : kind;
}
const memberName = (node) => ast.isEnumMember(node) || declarationKind(node) === "member" ? (0, declarations_1.nameOf)(node) : undefined;
exports.memberName = memberName;
const declarationName = (node) => {
    const kind = declarationKind(node);
    return kind && kind !== "member" ? (0, declarations_1.nameOf)(node) ?? "default" : undefined;
};
exports.declarationName = declarationName;
const endOf = (node) => {
    const { line, character } = node.getSourceFile().getLineAndCharacterOfPosition(node.getEnd());
    return { endColumn: character + 1, endLine: line + 1 };
};
exports.endOf = endOf;
const locationOf = (node, ends = false) => {
    const { column, line } = (0, legacy_position_1.legacyPosition)(node);
    return { column, line, ...(ends ? (0, exports.endOf)(node) : {}) };
};
exports.locationOf = locationOf;
const qualifiedNameOf = (node, name) => (0, declarations_1.topLevel)(node) ? undefined : (0, declarations_1.qualifiedName)(node, name ?? (0, exports.declarationName)(node) ?? "", (scope, label) => {
    const { line, column } = (0, legacy_position_1.legacyPosition)(scope);
    return `<${label}@${line}:${column}>`;
});
exports.qualifiedNameOf = qualifiedNameOf;
function signatureOf(node) {
    if (ast.isFunctionLikeDeclaration(node) && node.body && ast.isBlock(node.body)) {
        return node.getSourceFile().text.slice(node.getStart(), node.body.getStart()).trimEnd();
    }
    const kind = ast.isClassLikeDeclaration(node) ? ast.SyntaxKind.OpenBraceToken
        : ast.isVariableDeclaration(node) ? ast.SyntaxKind.EqualsToken : undefined;
    const end = kind === undefined ? undefined : node.getChildren().find((token) => token.kind === kind);
    return end ? node.getSourceFile().text.slice(node.getStart(), end.getStart()).trimEnd() : node.getText();
}
const topDeclarations = (source) => source.statements.flatMap((node) => {
    if (ast.isVariableStatement(node))
        return [...node.declarationList.declarations];
    return declarationKind(node) ? [node] : [];
});
exports.topDeclarations = topDeclarations;
function sourceModuleAst(source, filePath, context, nodes, exported, owners) {
    if (owners) {
        const members = nodes.flatMap((node) => ast.isClassLikeDeclaration(node) ||
            ast.isInterfaceDeclaration(node) || ast.isEnumDeclaration(node) ? [...node.members] : []);
        nodes.push(...members);
    }
    const declarations = [];
    for (const node of nodes) {
        const member = owners && (0, exports.memberName)(node);
        const kind = member === undefined ? declarationKind(node) : "member";
        const name = member ?? (0, exports.declarationName)(node);
        if (!kind || name === undefined)
            continue;
        const names = exported.get(node);
        const qualifiedName = (0, exports.qualifiedNameOf)(node, name);
        const identity = { filePath, kind, name, ...(qualifiedName === undefined ? {} : { qualifiedName }) };
        const location = (0, exports.locationOf)(node, context.includeEndPositions);
        owners?.set(node, { ...identity, ...location });
        declarations.push({
            ...location, defaultExport: names?.has("default") ?? false, exported: names !== undefined, ...identity,
            ...(context.includeDeclarationSignatures ? { signature: signatureOf(node) } : {}),
        });
    }
    if (owners) {
        const owner = { filePath, kind: "module", name: "<module>", line: 1, column: 1 };
        owners.set(source, owner);
        declarations.push({ ...owner, exported: false, defaultExport: false });
    }
    return {
        declarations,
        exportedDeclarations: declarations.filter(({ exported }) => exported),
        passThrough: source.statements.every((node) => ast.isExportDeclaration(node) || ast.isImportDeclaration(node) ||
            (ast.isExpressionStatement(node) && ast.isStringLiteral(node.expression))),
    };
}
