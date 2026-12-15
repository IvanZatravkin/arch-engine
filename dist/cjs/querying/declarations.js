"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectObjectMaps = exports.collectExports = exports.collectClasses = void 0;
/** Purpose: Collect declarations, compiler-resolved class edges, exports, and object maps. */
const ts_morph_1 = require("ts-morph");
const export_evidence_1 = require("./export-evidence");
const source_module_ast_1 = require("./source-module-ast");
const source_resolution_1 = require("./source-resolution");
const declarationRefs = (context, modules) => {
    const byAbsolutePath = new Map(modules.map((module) => [module.absolutePath, module]));
    return (node) => {
        if (!ts_morph_1.Node.isNode(node))
            return undefined;
        const module = byAbsolutePath.get((0, source_resolution_1.canonicalPath)(context.files, node.getSourceFile().getFilePath()));
        if (module === undefined)
            return undefined;
        if (!context.includeNestedDeclarations && (ts_morph_1.Node.isClassExpression(node) || ts_morph_1.Node.isFunctionExpression(node))) {
            return { filePath: module.filePath, kind: undefined, name: "default" };
        }
        const kind = (0, source_module_ast_1.declarationKind)(node);
        const qualifiedName = context.includeNestedDeclarations && (kind === "class" || kind === "function")
            ? (0, source_module_ast_1.qualifiedNameOf)(node) : undefined;
        return {
            filePath: module.filePath, kind, name: (0, source_module_ast_1.declarationName)(node) ?? "default",
            ...(qualifiedName === undefined ? {} : { qualifiedName }),
        };
    };
};
const declarationsForType = (type) => {
    const symbol = type.getSymbol();
    const aliased = symbol?.getAliasedSymbol();
    return aliased?.getDeclarations() ?? symbol?.getDeclarations() ?? [];
};
const safeBaseTypes = (declaration) => {
    try {
        return declaration.getBaseTypes();
    }
    catch {
        // External JavaScript heritage may have no compiler type; retain its unresolved fact.
        return [];
    }
};
const heritageFact = (kind, clause, derived, declarations, refForNode) => {
    const base = declarations.map(refForNode).find((ref) => ref !== undefined);
    const { column, line } = (0, source_module_ast_1.locationOf)(clause);
    return {
        ...(kind === undefined ? {} : { kind }),
        base, baseText: clause.getText(), column, derived, line, resolved: base !== undefined,
    };
};
const collectClasses = (context, modules, sourceFiles) => {
    const refForNode = declarationRefs(context, modules);
    const classes = [];
    const inheritance = [];
    for (const module of modules) {
        const sourceFile = sourceFiles.get(module.absolutePath);
        if (sourceFile === undefined)
            throw new Error(`Checked source is not loaded: ${module.filePath}`);
        const exported = new Set(module.ast.exportedDeclarations
            .filter(({ kind }) => kind === "class")
            .map(({ name, qualifiedName }) => qualifiedName ?? name));
        const declarations = !context.includeNestedDeclarations ? sourceFile.getClasses() : [
            ...sourceFile.getDescendantsOfKind(ts_morph_1.SyntaxKind.ClassDeclaration),
            ...sourceFile.getDescendantsOfKind(ts_morph_1.SyntaxKind.ClassExpression),
        ].sort((left, right) => left.getStart() - right.getStart());
        for (const declaration of declarations) {
            const name = declaration.getName() ?? "default";
            const qualifiedName = context.includeNestedDeclarations ? (0, source_module_ast_1.qualifiedNameOf)(declaration) : undefined;
            const { line, column } = (0, source_module_ast_1.locationOf)(declaration);
            classes.push({
                abstract: declaration.isAbstract(),
                column,
                exported: exported.has(qualifiedName ?? name),
                filePath: module.filePath,
                line,
                name,
                ...(qualifiedName === undefined ? {} : { qualifiedName }),
            });
            const derived = { filePath: module.filePath, kind: "class", name,
                ...(qualifiedName === undefined ? {} : { qualifiedName }) };
            const extendsClause = declaration.getExtends();
            if (extendsClause !== undefined) {
                inheritance.push(heritageFact(context.includeHeritageKinds ? "extends" : undefined, extendsClause, derived, safeBaseTypes(declaration).flatMap(declarationsForType), refForNode));
            }
            if (!context.includeHeritageKinds)
                continue;
            for (const clause of declaration.getImplements()) {
                const symbol = compilerOwns(clause) ? clause.getExpression().getSymbol() : undefined;
                const targets = symbol?.getAliasedSymbol()?.getDeclarations() ?? symbol?.getDeclarations() ?? [];
                inheritance.push(heritageFact("implements", clause, derived, targets, refForNode));
            }
        }
    }
    return { classes, inheritance };
};
exports.collectClasses = collectClasses;
const collectExports = (context, modules, sourceFiles) => (0, export_evidence_1.collectExports)(modules, sourceFiles, declarationRefs(context, modules));
exports.collectExports = collectExports;
const targetRef = (node, refForNode) => {
    if (!ts_morph_1.Node.isNode(node))
        return undefined;
    try {
        const symbol = ts_morph_1.Node.isShorthandPropertyAssignment(node) ? node.getValueSymbol() : node.getSymbol();
        const declarations = symbol?.getAliasedSymbol()?.getDeclarations() ?? symbol?.getDeclarations() ?? [];
        return declarations.map(refForNode).find((ref) => ref !== undefined);
    }
    catch {
        // Like external heritage, a selected JS expression may have no compiler symbol.
        return undefined;
    }
};
const compilerOwns = (node) => {
    const source = node.getSourceFile();
    return source.getProject().getProgram().compilerObject.getSourceFile(source.getFilePath()) !== undefined;
};
const objectLiteral = (node) => {
    if (node === undefined)
        return undefined;
    if (ts_morph_1.Node.isAsExpression(node) || ts_morph_1.Node.isSatisfiesExpression(node) || ts_morph_1.Node.isParenthesizedExpression(node)) {
        return objectLiteral(node.getExpression());
    }
    if (ts_morph_1.Node.isCallExpression(node) && node.getExpression().getText() === "Object.freeze" &&
        compilerOwns(node) &&
        node.getArguments().length === 1 && node.getExpression().getSymbol()?.getDeclarations().every((declaration) => declaration.getProject().getProgram().compilerObject.isSourceFileDefaultLibrary(declaration.getSourceFile().compilerNode)))
        return objectLiteral(node.getArguments()[0]);
    return node;
};
const literalValue = (node) => {
    if (node === undefined)
        return undefined;
    if (ts_morph_1.Node.isStringLiteral(node) || ts_morph_1.Node.isNumericLiteral(node) || ts_morph_1.Node.isNoSubstitutionTemplateLiteral(node)) {
        return node.getLiteralValue();
    }
    // Individually selected JS can be parsed while allowJs excludes it from the compiler program.
    // Its syntax remains observable, but asking the type checker about it can crash inside TypeScript.
    if (!compilerOwns(node))
        return undefined;
    return node.getType().getLiteralValue();
};
const objectMapEntries = (initializer, refForNode) => {
    return initializer.getProperties().flatMap((property) => {
        if (ts_morph_1.Node.isPropertyAssignment(property) || ts_morph_1.Node.isShorthandPropertyAssignment(property)) {
            const shorthand = ts_morph_1.Node.isShorthandPropertyAssignment(property);
            const valueNode = shorthand ? property.getNameNode() : property.getInitializer();
            const target = targetRef(shorthand ? property : valueNode, refForNode);
            const location = (0, source_module_ast_1.locationOf)(property);
            const name = property.getNameNode();
            const computed = ts_morph_1.Node.isComputedPropertyName(name);
            const key = computed ? literalValue(name.getExpression())
                : ts_morph_1.Node.isStringLiteral(name) || ts_morph_1.Node.isNumericLiteral(name) ? name.getLiteralValue() : property.getName();
            if ((typeof key !== "string" && typeof key !== "number") || (!shorthand && !computed && key === "__proto__")) {
                return [{ ...location, key: property.getName(), target: undefined }];
            }
            const value = literalValue(valueNode);
            return [{ column: location.column, key: String(key), line: location.line, target,
                    ...(typeof value === "string" || typeof value === "number" ? { value } : {}),
                }];
        }
        return [{ ...(0, source_module_ast_1.locationOf)(property), key: property.getText(), target: undefined }];
    });
};
const collectObjectMaps = (context, modules, sourceFiles) => {
    const refForNode = declarationRefs(context, modules);
    const objectMaps = [];
    for (const module of modules) {
        const sourceFile = sourceFiles.get(module.absolutePath);
        if (sourceFile === undefined)
            throw new Error(`Checked source is not loaded: ${module.filePath}`);
        const exported = new Set(module.ast.exportedDeclarations.map(({ name }) => name));
        for (const variable of sourceFile.getVariableDeclarations()) {
            const name = variable.getName();
            if (variable.getVariableStatement()?.getSourceFile() !== sourceFile)
                continue;
            const initializer = objectLiteral(variable.getInitializer());
            if (initializer === undefined || !ts_morph_1.Node.isObjectLiteralExpression(initializer))
                continue;
            const entries = objectMapEntries(initializer, refForNode);
            objectMaps.push({ entries, exported: exported.has(name), filePath: module.filePath, name });
        }
    }
    return objectMaps;
};
exports.collectObjectMaps = collectObjectMaps;
