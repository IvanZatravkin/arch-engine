"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectDeclarationAssociations = void 0;
/** Purpose: Associate source declarations and JSX uses with exact declaration occurrences. */
const node_path_1 = __importDefault(require("node:path"));
const ts_morph_1 = require("ts-morph");
const source_module_ast_1 = require("./source-module-ast");
const kindOf = (node) => {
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
    if (ts_morph_1.Node.isMethodDeclaration(node) || ts_morph_1.Node.isMethodSignature(node))
        return "method";
    if (ts_morph_1.Node.isConstructorDeclaration(node))
        return "constructor";
    if (ts_morph_1.Node.isGetAccessorDeclaration(node) || ts_morph_1.Node.isSetAccessorDeclaration(node) ||
        ts_morph_1.Node.isPropertyDeclaration(node) || ts_morph_1.Node.isPropertySignature(node))
        return "property";
    // Binding patterns (`const { a } = obj`) are not named declarations; their names are not identifiers.
    if (ts_morph_1.Node.isVariableDeclaration(node))
        return ts_morph_1.Node.isIdentifier(node.getNameNode()) ? "variable" : undefined;
    return undefined;
};
const nameOf = (node) => {
    if (ts_morph_1.Node.isConstructorDeclaration(node))
        return "constructor";
    return (0, source_module_ast_1.memberName)(node) ?? (0, source_module_ast_1.declarationName)(node);
};
const sourceDeclarations = (source) => {
    const declarations = [];
    source.forEachDescendant((node) => {
        if (kindOf(node) !== undefined && nameOf(node) !== undefined)
            declarations.push(node);
    });
    return declarations;
};
const nameNodeOf = (node) => {
    if (ts_morph_1.Node.isMethodDeclaration(node) || ts_morph_1.Node.isMethodSignature(node) || ts_morph_1.Node.isGetAccessorDeclaration(node) ||
        ts_morph_1.Node.isSetAccessorDeclaration(node) || ts_morph_1.Node.isPropertyDeclaration(node) || ts_morph_1.Node.isPropertySignature(node)) {
        return node.getNameNode().compilerNode;
    }
    if (ts_morph_1.Node.isClassDeclaration(node) || ts_morph_1.Node.isClassExpression(node) || ts_morph_1.Node.isEnumDeclaration(node) ||
        ts_morph_1.Node.isFunctionDeclaration(node) || ts_morph_1.Node.isFunctionExpression(node) || ts_morph_1.Node.isInterfaceDeclaration(node) ||
        ts_morph_1.Node.isModuleDeclaration(node) || ts_morph_1.Node.isTypeAliasDeclaration(node) || ts_morph_1.Node.isVariableDeclaration(node)) {
        return node.getNameNode()?.compilerNode;
    }
    return undefined;
};
const isTypeOnly = (node) => ts_morph_1.Node.isInterfaceDeclaration(node) ||
    ts_morph_1.Node.isTypeAliasDeclaration(node) ||
    ts_morph_1.Node.isMethodSignature(node) ||
    ts_morph_1.Node.isPropertySignature(node);
const isCallable = (node) => {
    if (isTypeOnly(node))
        return false;
    if (ts_morph_1.Node.isFunctionExpression(node) || ts_morph_1.Node.isFunctionLikeDeclaration(node))
        return true;
    if (ts_morph_1.Node.isVariableDeclaration(node) || ts_morph_1.Node.isPropertyDeclaration(node)) {
        const initializer = node.getInitializer();
        return ts_morph_1.Node.isArrowFunction(initializer) || ts_morph_1.Node.isFunctionExpression(initializer);
    }
    return false;
};
const containsJsx = (node) => {
    let found = false;
    const visit = (current) => {
        if (found)
            return;
        if (ts_morph_1.Node.isJsxElement(current) || ts_morph_1.Node.isJsxSelfClosingElement(current) || ts_morph_1.Node.isJsxFragment(current)) {
            found = true;
            return;
        }
        current.forEachChild(visit);
    };
    node.forEachChild(visit);
    return found;
};
const collectComponentNodes = (sourceFiles, nodes) => {
    const componentNodes = new Set();
    for (const source of sourceFiles) {
        const tags = [
            ...source.getDescendantsOfKind(ts_morph_1.SyntaxKind.JsxOpeningElement),
            ...source.getDescendantsOfKind(ts_morph_1.SyntaxKind.JsxSelfClosingElement),
        ];
        for (const tag of tags) {
            const name = ts_morph_1.Node.isJsxOpeningElement(tag) || ts_morph_1.Node.isJsxSelfClosingElement(tag)
                ? tag.getTagNameNode() : undefined;
            const symbol = name?.getSymbol();
            const target = symbol?.isAlias() ? (symbol.getAliasedSymbol() ?? symbol) : symbol;
            for (const declaration of target?.getDeclarations() ?? [])
                componentNodes.add(declaration.compilerNode);
        }
    }
    for (const node of nodes) {
        if (!isCallable(node) || !containsJsx(node))
            continue;
        componentNodes.add(node.compilerNode);
        for (const declaration of node.getSymbol()?.getDeclarations() ?? []) {
            if (isCallable(declaration))
                componentNodes.add(declaration.compilerNode);
        }
    }
    return componentNodes;
};
/** Builds exact declaration and name-node associations from already loaded Project sources. */
const collectDeclarationAssociations = (sources, rootDirectory) => {
    const sourceFiles = [...sources];
    const nodes = sourceFiles.flatMap(sourceDeclarations);
    const refs = new Map();
    const byCompilerNode = new Map();
    const componentNodes = collectComponentNodes(sourceFiles, nodes);
    const records = nodes.map((node) => {
        const kind = kindOf(node);
        const name = nameOf(node);
        if (kind === undefined || name === undefined)
            throw new Error("Declaration node lost its identity.");
        const file = node_path_1.default.relative(rootDirectory, node.getSourceFile().getFilePath()).split(node_path_1.default.sep).join("/");
        const ref = {
            file, kind, name, qualifiedName: (0, source_module_ast_1.qualifiedNameOf)(node, name) ?? name, start: node.getStart(),
        };
        refs.set(node, ref);
        byCompilerNode.set(node.compilerNode, ref);
        const nameNode = nameNodeOf(node);
        if (nameNode !== undefined)
            byCompilerNode.set(nameNode, ref);
        const typeOnly = isTypeOnly(node);
        return {
            node,
            record: {
                ref,
                ...(isCallable(node) ? { callable: true } : {}),
                ...(!typeOnly && componentNodes.has(node.compilerNode) ? { component: true } : {}),
                ...(typeOnly ? { typeOnly: true } : {}),
            },
        };
    });
    const declarations = records.map(({ node, record }) => {
        const owner = (0, source_module_ast_1.declarationOwnerOf)(node);
        const ownerRef = owner === undefined ? undefined : refs.get(owner);
        return { ...record, ...(ownerRef === undefined ? {} : { owner: ownerRef }) };
    });
    return {
        declarations,
        declarationAt(node) {
            if (ts_morph_1.Node.isNode(node))
                return byCompilerNode.get(node.compilerNode);
            return typeof node === "object" && node !== null ? byCompilerNode.get(node) : undefined;
        },
    };
};
exports.collectDeclarationAssociations = collectDeclarationAssociations;
