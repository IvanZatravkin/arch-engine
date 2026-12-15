"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sourceModuleAst = exports.declarationOwnerOf = exports.qualifiedNameOf = exports.endOf = exports.declarationName = exports.memberName = exports.declarationKind = void 0;
exports.locationOf = locationOf;
/** Purpose: Collect generic declaration and pass-through facts from one source AST. */
const ts_morph_1 = require("ts-morph");
const declarationKind = (node) => {
    if (ts_morph_1.Node.isClassDeclaration(node) || ts_morph_1.Node.isClassExpression(node))
        return "class";
    if (ts_morph_1.Node.isEnumDeclaration(node))
        return "enum";
    if (ts_morph_1.Node.isFunctionDeclaration(node) || ts_morph_1.Node.isFunctionExpression(node))
        return "function";
    if (ts_morph_1.Node.isInterfaceDeclaration(node))
        return "interface";
    if (ts_morph_1.Node.isModuleDeclaration(node))
        return "namespace";
    if (ts_morph_1.Node.isTypeAliasDeclaration(node))
        return "type";
    if (ts_morph_1.Node.isVariableDeclaration(node))
        return "variable";
    if (ts_morph_1.Node.isConstructorDeclaration(node) ||
        ts_morph_1.Node.isMethodDeclaration(node) ||
        ts_morph_1.Node.isMethodSignature(node) ||
        ts_morph_1.Node.isGetAccessorDeclaration(node) ||
        ts_morph_1.Node.isSetAccessorDeclaration(node) ||
        ts_morph_1.Node.isPropertyDeclaration(node) ||
        ts_morph_1.Node.isPropertySignature(node)) {
        return "member";
    }
    return undefined;
};
exports.declarationKind = declarationKind;
const memberName = (node) => {
    if (ts_morph_1.Node.isConstructorDeclaration(node))
        return "constructor";
    if (ts_morph_1.Node.isMethodDeclaration(node) || ts_morph_1.Node.isMethodSignature(node) ||
        ts_morph_1.Node.isGetAccessorDeclaration(node) || ts_morph_1.Node.isSetAccessorDeclaration(node) ||
        ts_morph_1.Node.isPropertyDeclaration(node) || ts_morph_1.Node.isPropertySignature(node) ||
        ts_morph_1.Node.isEnumMember(node))
        return node.getName();
    return undefined;
};
exports.memberName = memberName;
const declarationName = (node) => {
    if (ts_morph_1.Node.isClassDeclaration(node) ||
        ts_morph_1.Node.isClassExpression(node) ||
        ts_morph_1.Node.isEnumDeclaration(node) ||
        ts_morph_1.Node.isFunctionDeclaration(node) ||
        ts_morph_1.Node.isFunctionExpression(node) ||
        ts_morph_1.Node.isInterfaceDeclaration(node) ||
        ts_morph_1.Node.isModuleDeclaration(node) ||
        ts_morph_1.Node.isTypeAliasDeclaration(node) ||
        ts_morph_1.Node.isVariableDeclaration(node)) {
        return node.getName() ?? "default";
    }
    return undefined;
};
exports.declarationName = declarationName;
/** The end of a node as a 1-based line and the 1-based column after its last character. */
const endOf = (node) => {
    const { line, character } = node.getSourceFile().compilerNode.getLineAndCharacterOfPosition(node.getEnd());
    return { endColumn: character + 1, endLine: line + 1 };
};
exports.endOf = endOf;
function locationOf(node, ends = false) {
    const lineStart = node.getStartLinePos();
    return {
        column: node.getStart() - lineStart + 1,
        line: node.getStartLineNumber(),
        ...(ends ? (0, exports.endOf)(node) : {}),
    };
}
const anonymousScope = (node, kind) => {
    const { line, column } = locationOf(node);
    return `<${kind}@${line}:${column}>`;
};
// ts-morph's function-like guard omits FunctionExpression nodes.
const isFunctionLike = (node) => ts_morph_1.Node.isFunctionExpression(node) || ts_morph_1.Node.isFunctionLikeDeclaration(node);
const scopeName = (node) => {
    if (ts_morph_1.Node.isConstructorDeclaration(node))
        return "constructor";
    if (isFunctionLike(node)) {
        const parent = node.getParent();
        if (ts_morph_1.Node.isVariableDeclaration(parent) && parent.compilerNode.initializer === node.compilerNode)
            return parent.getName();
        return node.compilerNode.name?.getText() ?? anonymousScope(node, "callback");
    }
    if (ts_morph_1.Node.isClassDeclaration(node) || ts_morph_1.Node.isClassExpression(node) || ts_morph_1.Node.isModuleDeclaration(node) ||
        ts_morph_1.Node.isInterfaceDeclaration(node) || ts_morph_1.Node.isEnumDeclaration(node)) {
        return node.getName() ?? anonymousScope(node, "class");
    }
    // Nested type literals, aliases and method signatures own their members, so `X.meta.id` must not collapse into `X.id`.
    if (ts_morph_1.Node.isPropertySignature(node) || ts_morph_1.Node.isMethodSignature(node) || ts_morph_1.Node.isPropertyDeclaration(node) ||
        ts_morph_1.Node.isTypeAliasDeclaration(node)) {
        return node.getName();
    }
    if (ts_morph_1.Node.isBlock(node) && !isFunctionLike(node.getParent())) {
        return anonymousScope(node, "block");
    }
    return undefined;
};
// A top-level variable's type annotation owns the members it declares, as `Foo.id` for `const Foo: FC<{ id: string }>`.
// The initializer is not a scope: a function-valued initializer already takes the variable's name in `scopeName`.
const annotationScope = (ancestor, node) => {
    if (!ts_morph_1.Node.isVariableDeclaration(ancestor))
        return undefined;
    const typeNode = ancestor.getTypeNode();
    const statementParent = ancestor.getVariableStatement()?.getParent();
    if (typeNode === undefined || !ts_morph_1.Node.isIdentifier(ancestor.getNameNode()))
        return undefined;
    if (!ts_morph_1.Node.isSourceFile(statementParent) && !ts_morph_1.Node.isModuleBlock(statementParent))
        return undefined;
    return node.getStart() >= typeNode.getStart() && node.getEnd() <= typeNode.getEnd() ? ancestor.getName() : undefined;
};
const qualifiedNameOf = (node, name) => {
    if (ts_morph_1.Node.isSourceFile(node.getParent()))
        return undefined;
    if (ts_morph_1.Node.isVariableDeclaration(node) && ts_morph_1.Node.isSourceFile(node.getVariableStatement()?.getParent())) {
        return undefined;
    }
    const ancestorScopes = node.getAncestors().reverse().map((ancestor) => scopeName(ancestor) ?? annotationScope(ancestor, node));
    return [...ancestorScopes, scopeName(node) ?? name ?? (0, exports.declarationName)(node)]
        .filter((part) => part !== undefined).join(".");
};
exports.qualifiedNameOf = qualifiedNameOf;
/** Finds the nearest declaration that lexically owns this declaration node. */
const declarationOwnerOf = (node) => node.getAncestors().find((ancestor) => (0, exports.declarationKind)(ancestor) !== undefined &&
    ((0, exports.memberName)(ancestor) ?? (0, exports.declarationName)(ancestor)) !== undefined);
exports.declarationOwnerOf = declarationOwnerOf;
const signatureOf = (node) => {
    let end;
    if (ts_morph_1.Node.isClassDeclaration(node) || ts_morph_1.Node.isClassExpression(node)) {
        end = node.getFirstChildByKind(ts_morph_1.SyntaxKind.OpenBraceToken);
    }
    else if (isFunctionLike(node)) {
        end = node.getFirstChildByKind(ts_morph_1.SyntaxKind.Block);
    }
    else if (ts_morph_1.Node.isVariableDeclaration(node)) {
        end = node.getFirstChildByKind(ts_morph_1.SyntaxKind.EqualsToken);
    }
    return end === undefined ? node.getText() : node.getSourceFile().getFullText().slice(node.getStart(), end.getStart()).trimEnd();
};
const directExports = (sourceFile) => {
    const exported = new Map();
    for (const [name, declarations] of sourceFile.getExportedDeclarations()) {
        for (const declaration of declarations) {
            if (declaration.getSourceFile() !== sourceFile)
                continue;
            const names = exported.get(declaration) ?? new Set();
            names.add(name);
            exported.set(declaration, names);
        }
    }
    return exported;
};
const topLevelDeclarations = (sourceFile) => sourceFile.getStatements().flatMap((statement) => {
    if (ts_morph_1.Node.isClassDeclaration(statement) ||
        ts_morph_1.Node.isEnumDeclaration(statement) ||
        ts_morph_1.Node.isFunctionDeclaration(statement) ||
        ts_morph_1.Node.isInterfaceDeclaration(statement) ||
        ts_morph_1.Node.isModuleDeclaration(statement) ||
        ts_morph_1.Node.isTypeAliasDeclaration(statement)) {
        return [statement];
    }
    return ts_morph_1.Node.isVariableStatement(statement) ? statement.getDeclarations() : [];
});
const factFor = (filePath, node, exportedNames, includeSignatures, ends, relationOwners) => {
    const member = relationOwners === undefined ? undefined : (0, exports.memberName)(node);
    const kind = member === undefined ? (0, exports.declarationKind)(node) : "member";
    const name = member ?? (0, exports.declarationName)(node);
    if (kind === undefined || name === undefined)
        return undefined;
    const names = exportedNames.get(node);
    const location = locationOf(node, ends);
    const qualifiedName = (0, exports.qualifiedNameOf)(node, name);
    const identity = { filePath, kind, name, ...(qualifiedName === undefined ? {} : { qualifiedName }) };
    relationOwners?.set(node, { ...identity, ...location });
    return {
        ...location,
        defaultExport: names?.has("default") ?? false,
        exported: names !== undefined,
        ...identity,
        ...(includeSignatures ? { signature: signatureOf(node) } : {}),
    };
};
const passThroughSource = (sourceFile) => sourceFile.getStatements().length === 0 ||
    sourceFile.getStatements().every((statement) => ts_morph_1.Node.isExportDeclaration(statement) ||
        ts_morph_1.Node.isImportDeclaration(statement) ||
        (ts_morph_1.Node.isExpressionStatement(statement) &&
            ts_morph_1.Node.isStringLiteral(statement.getExpression())));
const sourceModuleAst = (sourceFile, filePath, { includeDeclarationSignatures = false, includeEndPositions = false, includeNestedDeclarations = false }, relationOwners) => {
    const exportedNames = directExports(sourceFile);
    const nodes = topLevelDeclarations(sourceFile);
    if (includeNestedDeclarations)
        sourceFile.forEachDescendant((node) => {
            if (ts_morph_1.Node.isClassExpression(node) || ts_morph_1.Node.isFunctionExpression(node) ||
                ((ts_morph_1.Node.isClassDeclaration(node) || ts_morph_1.Node.isFunctionDeclaration(node)) && node.getParent() !== sourceFile)) {
                nodes.push(node);
            }
        });
    if (relationOwners !== undefined) {
        const members = nodes.flatMap((node) => ts_morph_1.Node.isClassDeclaration(node) || ts_morph_1.Node.isClassExpression(node) ||
            ts_morph_1.Node.isInterfaceDeclaration(node) || ts_morph_1.Node.isEnumDeclaration(node) ? node.getMembers() : []);
        nodes.push(...members);
    }
    const declarations = nodes
        .map((node) => factFor(filePath, node, exportedNames, includeDeclarationSignatures, includeEndPositions, relationOwners))
        .filter((fact) => fact !== undefined);
    if (relationOwners !== undefined) {
        const owner = { filePath, kind: "module", name: "<module>", line: 1, column: 1 };
        relationOwners.set(sourceFile, owner);
        declarations.push({ ...owner, exported: false, defaultExport: false });
    }
    return {
        declarations,
        exportedDeclarations: declarations.filter(({ exported }) => exported),
        passThrough: passThroughSource(sourceFile),
    };
};
exports.sourceModuleAst = sourceModuleAst;
