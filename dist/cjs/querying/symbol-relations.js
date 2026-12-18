"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectSymbolRelations = exports.walkSymbolNodes = exports.isReference = exports.literalKey = exports.operandOf = void 0;
/** Purpose: Read declaration-to-declaration relations from selected TypeScript syntax. */
const node_path_1 = __importDefault(require("node:path"));
const ts_morph_1 = require("ts-morph");
const source_resolution_1 = require("./source-resolution");
const source_module_ast_1 = require("./source-module-ast");
const symbols_1 = require("./symbols");
const localBindingName = (node) => ts_morph_1.Node.isPropertyAssignment(node) || ts_morph_1.Node.isParameterDeclaration(node) ||
    ts_morph_1.Node.isBindingElement(node) || ts_morph_1.Node.isTypeParameterDeclaration(node) ? node.getName() : undefined;
const isIntrinsicJsxTag = (node) => ts_morph_1.Node.isIdentifier(node) && /^[a-z]/u.test(node.getText());
const operandOf = (node) => {
    if (ts_morph_1.Node.isParenthesizedExpression(node) || ts_morph_1.Node.isAsExpression(node) ||
        ts_morph_1.Node.isTypeAssertion(node) || ts_morph_1.Node.isNonNullExpression(node) || ts_morph_1.Node.isSatisfiesExpression(node)) {
        return (0, exports.operandOf)(node.getExpression());
    }
    return node;
};
exports.operandOf = operandOf;
const literalKey = (node) => {
    if (!ts_morph_1.Node.isElementAccessExpression(node))
        return undefined;
    const argument = node.getArgumentExpression();
    return ts_morph_1.Node.isStringLiteral(argument) || ts_morph_1.Node.isNumericLiteral(argument) ? argument : undefined;
};
exports.literalKey = literalKey;
const isReference = (node) => {
    if (ts_morph_1.Node.isPropertyAccessExpression(node) || ts_morph_1.Node.isQualifiedName(node) ||
        ts_morph_1.Node.isShorthandPropertyAssignment(node))
        return true;
    if (ts_morph_1.Node.isElementAccessExpression(node))
        return (0, exports.literalKey)(node) !== undefined;
    if (!ts_morph_1.Node.isIdentifier(node))
        return false;
    const { compilerNode: identifier } = node;
    const parent = identifier.parent;
    if (ts_morph_1.ts.isImportSpecifier(parent) || ts_morph_1.ts.isExportSpecifier(parent) || ts_morph_1.ts.isImportClause(parent) ||
        ts_morph_1.ts.isNamespaceImport(parent) || ts_morph_1.ts.isNamespaceExport(parent) || ts_morph_1.ts.isImportEqualsDeclaration(parent) ||
        ts_morph_1.ts.isJsxAttribute(parent) || ts_morph_1.ts.isJsxNamespacedName(parent) || ts_morph_1.ts.isMetaProperty(parent) ||
        ts_morph_1.ts.isLabeledStatement(parent) || ts_morph_1.ts.isBreakOrContinueStatement(parent))
        return false;
    if (ts_morph_1.ts.isQualifiedName(parent) && parent.right === identifier)
        return false;
    if (ts_morph_1.ts.isBindingElement(parent) && parent.propertyName === identifier)
        return false;
    return !("name" in parent && parent.name === identifier);
};
exports.isReference = isReference;
/** The canonical ownership walk shared by legacy relations and rich review observations. */
const walkSymbolNodes = (file, initialOwner, ownerFor, visit) => {
    const walk = (node, enclosing) => {
        if (ts_morph_1.Node.isJsxClosingElement(node))
            return;
        const owner = ownerFor(node) ?? enclosing;
        visit(node, owner);
        node.forEachChild((child) => walk(child, owner));
    };
    walk(file, ownerFor(file) ?? initialOwner);
};
exports.walkSymbolNodes = walkSymbolNodes;
const externalPathOf = (declaration, relative, program) => {
    const file = declaration.getSourceFile();
    const absolute = file.getFilePath();
    const parts = absolute.replaceAll("\\", "/").split("/");
    const installedAt = parts.lastIndexOf("node_modules");
    if (installedAt >= 0)
        return parts.slice(installedAt + 1).join("/");
    if (program.isSourceFileDefaultLibrary(file.compilerNode))
        return `typescript/lib/${node_path_1.default.basename(absolute)}`;
    const externalLibrary = program.isSourceFileFromExternalLibrary(file.compilerNode);
    if (externalLibrary) {
        const host = (0, source_resolution_1.projectResolutionHost)(declaration.getProject());
        const manifest = ts_morph_1.ts.findConfigFile(node_path_1.default.dirname(absolute), (candidate) => host.fileExists(candidate), "package.json");
        if (manifest !== undefined) {
            const name = ts_morph_1.ts.readConfigFile(manifest, (candidate) => host.readFile?.(candidate)).config?.name;
            if (typeof name === "string" && name.length > 0) {
                return `${name}/${(0, symbols_1.projectPath)(file, node_path_1.default.dirname(manifest))}`;
            }
        }
    }
    const ambient = declaration.getFirstAncestor((ancestor) => ts_morph_1.Node.isModuleDeclaration(ancestor) && ts_morph_1.Node.isStringLiteral(ancestor.getNameNode()));
    if (ts_morph_1.Node.isModuleDeclaration(ambient)) {
        const moduleName = ambient.getNameNode().asKindOrThrow(ts_morph_1.SyntaxKind.StringLiteral).getLiteralValue();
        if (!moduleName.startsWith(".") && !node_path_1.default.isAbsolute(moduleName)) {
            const declarationPath = relative.startsWith("../") || node_path_1.default.isAbsolute(relative) ? node_path_1.default.basename(absolute) : relative;
            return `${moduleName}/${declarationPath}`;
        }
    }
    return externalLibrary ? null : undefined;
};
const collectSymbolRelations = (sourceFiles, rootDirectory, owners, ends = false) => {
    const relations = [];
    const refs = new Map();
    const refOf = (node, program) => {
        if (refs.has(node))
            return refs.get(node);
        const member = (0, source_module_ast_1.memberName)(node);
        const name = member ?? (0, source_module_ast_1.declarationName)(node) ?? localBindingName(node);
        if (name === undefined)
            return undefined;
        const kind = member === undefined ? (0, source_module_ast_1.declarationKind)(node) : "member";
        const qualifiedName = (0, source_module_ast_1.qualifiedNameOf)(node, name);
        const filePath = (0, symbols_1.projectPath)(node.getSourceFile(), rootDirectory);
        const externalPath = externalPathOf(node, filePath, program);
        const target = {
            filePath: externalPath ?? filePath,
            ...(kind === undefined ? {} : { kind }),
            name,
            ...(qualifiedName === undefined ? {} : { qualifiedName }),
            ...(0, source_module_ast_1.locationOf)(node, ends),
        };
        const resolved = externalPath === null ? undefined
            : externalPath === undefined ? { target } : { target, external: true };
        refs.set(node, resolved);
        return resolved;
    };
    for (const file of sourceFiles) {
        const { compilerObject: program } = file.getProject().getProgram();
        const programOwnsFile = program.getSourceFile(file.getFilePath()) === file.compilerNode;
        const checker = file.getProject().getTypeChecker();
        const filePath = (0, symbols_1.projectPath)(file, rootDirectory);
        const callees = new Set();
        const observe = (ownerRef, site, operand, kind) => {
            const evidence = { filePath, ...(0, source_module_ast_1.locationOf)(site, ends) };
            const symbolNode = ts_morph_1.Node.isElementAccessExpression(operand) ? (0, exports.literalKey)(operand) : operand;
            const symbol = programOwnsFile ? (0, symbols_1.resolvedSymbol)(ts_morph_1.Node.isShorthandPropertyAssignment(operand)
                ? operand.getValueSymbol() : symbolNode?.getSymbol()) : undefined;
            const value = symbol?.getValueDeclaration();
            let target = value === undefined ? undefined : refOf(value, program);
            if (target === undefined) {
                for (const declaration of symbol?.getDeclarations() ?? []) {
                    target = refOf(declaration, program);
                    if (target !== undefined)
                        break;
                }
            }
            if (target === undefined && programOwnsFile && (ts_morph_1.Node.isCallExpression(site) || ts_morph_1.Node.isNewExpression(site))) {
                const declaration = checker.getResolvedSignature(site)?.getDeclaration();
                if (declaration !== undefined)
                    target = refOf(declaration, program);
            }
            relations.push({
                source: ownerRef, kind, evidence,
                ...(ends ? { operandText: operand.getText() } : {}),
                ...(target ?? { targetText: operand.getText() }),
            });
        };
        const fileOwner = owners.get(file);
        if (fileOwner === undefined)
            throw new Error(`Missing symbol relation owner for ${filePath}`);
        (0, exports.walkSymbolNodes)(file, fileOwner, (node) => owners.get(node), (node, owner) => {
            if (ts_morph_1.Node.isJsxOpeningElement(node) || ts_morph_1.Node.isJsxSelfClosingElement(node)) {
                const tag = node.getTagNameNode();
                if (!isIntrinsicJsxTag(tag))
                    observe(owner, node, tag, "jsx");
            }
            if (ts_morph_1.Node.isCallExpression(node) || ts_morph_1.Node.isNewExpression(node)) {
                const operand = (0, exports.operandOf)(node.getExpression());
                callees.add(operand);
                if (operand.getKind() !== ts_morph_1.SyntaxKind.ImportKeyword) {
                    observe(owner, node, operand, ts_morph_1.Node.isNewExpression(node) ? "construct" : "call");
                }
            }
            else if (!callees.has(node) && (0, exports.isReference)(node)) {
                const { compilerNode } = node;
                const inType = ts_morph_1.ts.isPartOfTypeNode(compilerNode) || ts_morph_1.ts.isTypeQueryNode(compilerNode.parent) ||
                    ts_morph_1.ts.isImportTypeNode(compilerNode.parent);
                observe(owner, node, node, inType ? "type-reference" : "reference");
            }
        });
    }
    return relations;
};
exports.collectSymbolRelations = collectSymbolRelations;
