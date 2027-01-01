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
exports.collectPackageDeclarations = void 0;
/** Purpose: Resolve authored exports and preserve their declaration provenance. */
const ts = __importStar(require("typescript7/ast"));
const declarations_1 = require("../ts7-evidence/declarations");
const ts7_ordinary_ast_1 = require("../ts7-ordinary-ast");
const legacy_position_1 = require("../legacy-position");
const positionOf = (node) => {
    const { character, line } = node.getSourceFile().getLineAndCharacterOfPosition(node.getStart());
    return { column: character + 1, line: line + 1, ...(0, ts7_ordinary_ast_1.endOf)(node) };
};
const exportAliasLocations = (source, declaration, name, subpath, module, bindings) => {
    const locations = [];
    for (const statement of source.statements) {
        if (!ts.isExportDeclaration(statement) || !statement.exportClause || !ts.isNamedExports(statement.exportClause))
            continue;
        for (const specifier of statement.exportClause.elements) {
            if (specifier.name.text === name)
                locations.push({
                    filePath: bindings.file(source), module, name, subpath, ...positionOf(specifier),
                });
        }
    }
    if (locations.length === 0)
        locations.push({
            filePath: bindings.file(declaration.getSourceFile()), module, name, subpath, ...positionOf(declaration),
        });
    return locations;
};
const hasJsDoc = (node) => ts.getJSDocCommentsAndTags(node).some((doc) => (ts.getTextOfJSDocComment(doc.comment)?.trim().length ?? 0) > 0 || (ts.isJSDoc(doc) && (doc.tags?.length ?? 0) > 0));
const declarationKindOf = (node) => {
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node))
        return "class";
    if (ts.isEnumDeclaration(node))
        return "enum";
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node))
        return "function";
    if (ts.isInterfaceDeclaration(node))
        return "interface";
    if (ts.isModuleDeclaration(node))
        return "namespace";
    if (ts.isTypeAliasDeclaration(node))
        return "type";
    if (ts.isVariableDeclaration(node) || ts.isExportAssignment(node))
        return "variable";
    return "member";
};
const publicMember = (node) => {
    if (ts.isConstructorDeclaration(node))
        return false;
    const modifiers = node.getModifiers() ?? [];
    return !modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.PrivateKeyword || modifier.kind === ts.SyntaxKind.ProtectedKeyword) &&
        !(0, declarations_1.nameOf)(node)?.startsWith("#");
};
const isSurfaceMember = (node) => ts.isMethodDeclaration(node) || ts.isMethodSignatureDeclaration(node) ||
    ts.isPropertyDeclaration(node) || ts.isPropertySignatureDeclaration(node) || ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) || ts.isEnumMember(node) || ts.isParameterDeclaration(node);
const memberNodesOf = (node) => {
    if (ts.isClassLikeDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isEnumDeclaration(node)) {
        const members = [];
        const parameters = [];
        for (const member of node.members) {
            if (isSurfaceMember(member) && publicMember(member))
                members.push(member);
            if (ts.isConstructorDeclaration(member))
                for (const parameter of member.parameters) {
                    if (publicMember(parameter) && parameter.getModifiers()?.some(({ kind }) => kind === ts.SyntaxKind.PublicKeyword || kind === ts.SyntaxKind.ReadonlyKeyword))
                        parameters.push(parameter);
                }
        }
        return [...members, ...parameters];
    }
    return [];
};
const collectPackageDeclarations = (entries, context, bindings, ambiguousExports) => {
    // Match the base projection when joining declarations. Alias spans always refer to the written token.
    const location = context.typescript?.tree.typescriptEvidence ? positionOf
        : (node) => ({ ...(0, legacy_position_1.legacyPosition)(node), ...(0, ts7_ordinary_ast_1.endOf)(node) });
    const ambiguous = new Set(ambiguousExports.map(({ filePath, name }) => `${filePath}\u0000${name}`));
    const moduleKinds = new Map(context.sourceModules.map(({ filePath, kind }) => [filePath.replaceAll("\\", "/"), kind]));
    const groups = new Map();
    const add = (node, alias, parent) => {
        const name = (0, declarations_1.nameOf)(node) ?? alias.name;
        const kind = parent === undefined ? declarationKindOf(node) : "member";
        const qualifiedName = parent === undefined ? name : `${parent.name}.${name}`;
        const filePath = bindings.file(node.getSourceFile());
        const isStatic = node.getModifiers()?.some(({ kind }) => kind === ts.SyntaxKind.StaticKeyword) ?? false;
        const key = parent === undefined
            ? `${filePath}:${ts.isFunctionDeclaration(node) ? `${kind}:${name}` : node.getStart()}`
            : `${filePath}:${parent.kind}:${parent.name}:${qualifiedName}:${isStatic}`;
        const group = groups.get(key) ?? {
            aliases: [], kind, name, nodes: [], ...(parent === undefined ? {} : { parentKind: parent.kind, parentName: parent.name }),
            qualifiedName, static: isStatic,
        };
        if (!group.aliases.some((item) => item.filePath === alias.filePath && item.module === alias.module &&
            item.name === alias.name && item.subpath === alias.subpath && item.line === alias.line && item.column === alias.column))
            group.aliases.push(alias);
        if (!group.nodes.includes(node))
            group.nodes.push(node);
        groups.set(key, group);
        if (parent === undefined && name !== undefined &&
            (kind === "class" || kind === "interface" || kind === "enum"))
            for (const member of memberNodesOf(node)) {
                const memberName = (0, declarations_1.nameOf)(member) ?? ts.formatSyntaxKind(member.kind);
                add(member, { ...alias, name: `${alias.name}.${memberName}` }, { kind, name });
            }
    };
    const visit = (source, subpath, prefix, entryModule, ancestors) => {
        if (ancestors.has(source))
            return;
        const filePath = bindings.file(source);
        for (const [name, nodes] of bindings.declarations(source))
            for (const node of nodes) {
                if (ambiguous.has(`${filePath}\u0000${name}`))
                    continue;
                if (ts.isSourceFile(node) && !bindings.external(node)) {
                    visit(node, subpath, `${prefix}${name}.`, entryModule, new Set([...ancestors, source]));
                    continue;
                }
                for (const alias of exportAliasLocations(source, node, name, subpath, entryModule, bindings)) {
                    add(node, { ...alias, name: `${prefix}${alias.name}` });
                }
            }
    };
    for (const entry of entries) {
        if (entry.state !== "resolved" || entry.module === undefined)
            continue;
        const source = bindings.session.sourceFor(entry.module);
        if (source !== undefined)
            visit(source, entry.subpath, "", entry.module, new Set());
    }
    return [...groups].map(([, { aliases, kind, name, nodes, parentKind, parentName, qualifiedName, static: isStatic }]) => {
        const node = nodes[0];
        const source = node.getSourceFile();
        const filePath = bindings.file(source);
        return {
            aliases,
            ...location(node),
            documented: (() => {
                const visible = nodes.filter((item) => (ts.isMethodDeclaration(item) || ts.isFunctionDeclaration(item)) && item.body === undefined);
                return (visible.length > 0 ? visible : nodes).some(hasJsDoc);
            })(),
            external: bindings.external(source) || filePath.startsWith("../"),
            exportedAs: aliases.map(({ name, subpath }) => ({ name, subpath })),
            filePath,
            kind,
            locations: nodes.map(location),
            moduleKind: moduleKinds.get(filePath),
            name,
            ...(parentKind === undefined ? {} : { parentKind, parentName }),
            qualifiedName,
            static: isStatic,
        };
    }).sort((left, right) => `${left.filePath}:${left.line}:${left.name}`.localeCompare(`${right.filePath}:${right.line}:${right.name}`));
};
exports.collectPackageDeclarations = collectPackageDeclarations;
