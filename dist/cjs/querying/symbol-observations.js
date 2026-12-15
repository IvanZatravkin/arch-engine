"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectSymbolObservations = void 0;
/** Purpose: Collect serializable TypeScript symbol sites from one selected AST walk. */
const node_module_1 = require("node:module");
const ts_morph_1 = require("ts-morph");
const require_binding_1 = require("./require-binding");
const symbol_relations_1 = require("./symbol-relations");
const symbols_1 = require("./symbols");
const workspace_resolution_1 = require("./workspace-resolution");
const spanOf = (node, file) => {
    const start = node.getStart();
    const end = node.getEnd();
    const source = node.getSourceFile().compilerNode;
    const startPosition = source.getLineAndCharacterOfPosition(start);
    const endPosition = source.getLineAndCharacterOfPosition(end);
    return {
        file, start, end, line: startPosition.line + 1, column: startPosition.character + 1,
        endLine: endPosition.line + 1, endColumn: endPosition.character + 1,
    };
};
const inType = (node) => {
    const compilerNode = node.compilerNode;
    return ts_morph_1.ts.isPartOfTypeNode(compilerNode) || ts_morph_1.ts.isTypeQueryNode(compilerNode.parent) ||
        ts_morph_1.ts.isImportTypeNode(compilerNode.parent);
};
const markName = (node, handled, markRoot = true) => {
    let current = node;
    while (ts_morph_1.Node.isPropertyAccessExpression(current) || ts_morph_1.Node.isElementAccessExpression(current) ||
        ts_morph_1.Node.isQualifiedName(current)) {
        handled.add(current);
        if (ts_morph_1.Node.isPropertyAccessExpression(current)) {
            handled.add(current.getNameNode());
            current = current.getExpression();
        }
        else if (ts_morph_1.Node.isQualifiedName(current)) {
            handled.add(current.getRight());
            current = current.getLeft();
        }
        else {
            const key = (0, symbol_relations_1.literalKey)(current);
            if (key !== undefined)
                handled.add(key);
            current = current.getExpression();
        }
    }
    if (markRoot)
        handled.add(current);
};
const propertyName = (key) => ts_morph_1.Node.isStringLiteral(key) ? key.getLiteralValue() : key.getText();
/** A bare specifier names a package; relative, absolute, `#` subpath and built-in specifiers do not. */
const packageOfSpecifier = (specifier) => specifier === undefined || /^[./#]/u.test(specifier) || (0, node_module_1.isBuiltin)(specifier) ? undefined : (0, workspace_resolution_1.packageNameOf)(specifier);
const installedPackageOf = (targetNode) => {
    const normalized = targetNode.getSourceFile().getFilePath().replaceAll("\\", "/");
    const installedAt = normalized.lastIndexOf("/node_modules/");
    if (installedAt < 0)
        return undefined;
    const parts = normalized.slice(installedAt + "/node_modules/".length).split("/");
    return parts[0]?.startsWith("@") === true ? parts.slice(0, 2).join("/") : parts[0];
};
/**
 * An import of a package that is not installed has no declaration: its alias keeps only the
 * import binding, and the specifier that binding was written with names the package.
 */
const unresolvedImportPackage = (symbol) => {
    if (symbol?.isAlias() !== true)
        return undefined;
    const binding = symbol.getDeclarations()[0];
    if (binding === undefined)
        return undefined;
    if (ts_morph_1.Node.isImportEqualsDeclaration(binding)) {
        const reference = binding.getModuleReference();
        const expression = ts_morph_1.Node.isExternalModuleReference(reference) ? reference.getExpression() : undefined;
        return packageOfSpecifier(ts_morph_1.Node.isStringLiteral(expression) ? expression.getLiteralValue() : undefined);
    }
    return packageOfSpecifier(binding.getAncestors().find(ts_morph_1.Node.isImportDeclaration)?.getModuleSpecifierValue());
};
/** An unresolved target is attributed through the import binding of the written symbol. */
const externalPackageOf = (targetNode, symbolNode) => targetNode === undefined ? unresolvedImportPackage(symbolNode.getSymbol()) : installedPackageOf(targetNode);
/**
 * Only module-level and function-valued variables own their sites. A local value
 * (`const z = s['width']`) passes its sites to the enclosing declaration instead.
 */
const ownsSites = (node, declarationFor) => {
    if (declarationFor(node) === undefined)
        return false;
    if (!ts_morph_1.Node.isVariableDeclaration(node))
        return true;
    if (!ts_morph_1.Node.isIdentifier(node.getNameNode()))
        return false;
    const initializer = node.getInitializer();
    if (initializer !== undefined && (ts_morph_1.Node.isArrowFunction(initializer) || ts_morph_1.Node.isFunctionExpression(initializer)))
        return true;
    const parent = node.getVariableStatement()?.getParent();
    return parent !== undefined && ts_morph_1.Node.isSourceFile(parent);
};
/**
 * Captures resolved and unresolved sites together. Targets are emitted only from checker
 * declarations registered by this run; spelling alone never binds an unresolved local.
 */
const collectSymbolObservations = (sourceFiles, options) => {
    const observations = [];
    for (const file of sourceFiles) {
        const filePath = (0, symbols_1.projectPath)(file, options.rootDirectory);
        const program = file.getProject().getProgram().compilerObject;
        if (program.getSourceFile(file.getFilePath()) !== file.compilerNode)
            continue;
        const checker = file.getProject().getTypeChecker();
        const callees = new Set();
        const handled = new Set();
        const append = (owner, site, operand, kind, symbolNode = operand, signatureTarget, shadowedRequire) => {
            const symbol = (0, symbols_1.resolvedSymbol)(symbolNode.getSymbol());
            const targetNode = symbol?.getValueDeclaration() ?? signatureTarget ?? symbol?.getDeclarations()?.[0];
            const target = targetNode === undefined ? undefined : options.declarationFor(targetNode);
            const ownerRef = options.declarationFor(owner);
            const text = options.print(site);
            const externalPackage = externalPackageOf(targetNode, symbolNode);
            const route = options.routeFor?.(operand, targetNode);
            observations.push({
                kind, span: spanOf(site, filePath),
                ...(ownerRef === undefined ? {} : { owner: ownerRef }),
                operand: operand.getText(), text, fingerprint: options.fingerprint(text),
                ...(target === undefined ? {} : { target }),
                ...(externalPackage === undefined ? {} : { externalPackage }),
                ...(route === undefined ? {} : { route }),
                ...(shadowedRequire ? { requireIsShadowed: true } : {}),
            });
        };
        (0, symbol_relations_1.walkSymbolNodes)(file, file, (node) => (ownsSites(node, options.declarationFor) ? node : undefined), (node, owner) => {
            if (ts_morph_1.Node.isCallExpression(node) || ts_morph_1.Node.isNewExpression(node)) {
                const operand = (0, symbol_relations_1.operandOf)(node.getExpression());
                callees.add(operand);
                markName(operand, handled, ts_morph_1.Node.isIdentifier(operand));
                if (operand.getKind() !== ts_morph_1.SyntaxKind.ImportKeyword) {
                    const signature = checker.getResolvedSignature(node);
                    const resolved = (0, symbols_1.resolvedSymbol)(operand.getSymbol());
                    const target = resolved?.getValueDeclaration() ?? signature?.getDeclaration();
                    const shadowed = ts_morph_1.Node.isCallExpression(node) && ts_morph_1.Node.isIdentifier(operand) &&
                        operand.getText() === "require" && (0, require_binding_1.requireIsShadowed)(operand);
                    append(owner, node, operand, ts_morph_1.Node.isNewExpression(node) ? "construct" : "call", operand, target, shadowed ? true : undefined);
                }
            }
            else if (ts_morph_1.Node.isExpressionWithTypeArguments(node) && ts_morph_1.Node.isHeritageClause(node.getParent())) {
                markName(node.getExpression(), handled, false);
                append(owner, node, node.getExpression(), "heritage");
            }
            else if (ts_morph_1.Node.isJsxOpeningElement(node) || ts_morph_1.Node.isJsxSelfClosingElement(node)) {
                const tag = node.getTagNameNode();
                markName(tag, handled, false);
                append(owner, node, tag, "jsx");
            }
            else if (ts_morph_1.Node.isBindingElement(node) && ts_morph_1.Node.isObjectBindingPattern(node.getParent()) && !node.getDotDotDotToken()) {
                const key = node.getPropertyNameNode() ?? (ts_morph_1.Node.isIdentifier(node.getNameNode()) ? node.getNameNode() : undefined);
                if (key !== undefined && (ts_morph_1.Node.isIdentifier(key) || ts_morph_1.Node.isStringLiteral(key) || ts_morph_1.Node.isNumericLiteral(key))) {
                    const sourceType = checker.getTypeAtLocation(node.getParent()).getNonNullableType();
                    const property = sourceType.getProperty(propertyName(key));
                    const target = property?.getValueDeclaration() ?? property?.getDeclarations()?.[0] ?? key;
                    append(owner, node, key, "reference", target);
                }
            }
            else if (!callees.has(node) && !handled.has(node) && ts_morph_1.Node.isElementAccessExpression(node)) {
                const key = (0, symbol_relations_1.literalKey)(node);
                if (key === undefined)
                    return;
                const sourceType = checker.getTypeAtLocation(node.getExpression()).getNonNullableType();
                const property = sourceType.getProperty(propertyName(key));
                handled.add(key);
                const target = property?.getValueDeclaration() ?? property?.getDeclarations()?.[0] ?? key;
                append(owner, node, node, inType(node) ? "type-reference" : "reference", target);
            }
            else if (!callees.has(node) && !handled.has(node) && (0, symbol_relations_1.isReference)(node)) {
                append(owner, node, node, inType(node) ? "type-reference" : "reference");
            }
        });
    }
    return observations;
};
exports.collectSymbolObservations = collectSymbolObservations;
