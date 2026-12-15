"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.requireIsShadowed = void 0;
/** Purpose: Distinguish bare loader calls from local bindings without changing compiler inputs. */
const ts_morph_1 = require("ts-morph");
const source_resolution_1 = require("./source-resolution");
const lexicalScope = (node) => node.getFirstAncestorOrThrow((ancestor) => ts_morph_1.Node.isBlock(ancestor) || ts_morph_1.Node.isModuleBlock(ancestor) || ts_morph_1.Node.isSourceFile(ancestor) || ts_morph_1.Node.isCaseBlock(ancestor) ||
    ts_morph_1.Node.isForStatement(ancestor) || ts_morph_1.Node.isForInStatement(ancestor) || ts_morph_1.Node.isForOfStatement(ancestor));
const functionScope = (node) => {
    const owner = node.getFirstAncestorOrThrow((ancestor) => ts_morph_1.Node.isFunctionLikeDeclaration(ancestor) || ts_morph_1.Node.isClassStaticBlockDeclaration(ancestor) || ts_morph_1.Node.isModuleBlock(ancestor) || ts_morph_1.Node.isSourceFile(ancestor));
    return ts_morph_1.Node.isFunctionLikeDeclaration(owner) ? owner.getFirstChildByKindOrThrow(ts_morph_1.SyntaxKind.Block) : owner;
};
const wrapperRedeclaration = (node) => {
    if (!ts_morph_1.Node.isVariableDeclaration(node) || node.getInitializer() || ts_morph_1.Node.isCatchClause(node.getParent()))
        return false;
    const list = node.getFirstAncestorByKindOrThrow(ts_morph_1.SyntaxKind.VariableDeclarationList);
    if (list.getDeclarationKind() !== ts_morph_1.VariableDeclarationKind.Var || !ts_morph_1.Node.isSourceFile(functionScope(node)) ||
        ts_morph_1.Node.isForInStatement(list.getParent()) || ts_morph_1.Node.isForOfStatement(list.getParent()))
        return false;
    const source = node.getSourceFile();
    const options = source.getProject().getCompilerOptions();
    const format = ts_morph_1.ts.getImpliedNodeFormatForFile(source.getFilePath(), undefined, (0, source_resolution_1.projectResolutionHost)(source.getProject()), { moduleResolution: ts_morph_1.ts.ModuleResolutionKind.NodeNext });
    const commonJsEmit = options.module === ts_morph_1.ts.ModuleKind.CommonJS ||
        (options.module !== undefined && options.module >= ts_morph_1.ts.ModuleKind.Node16 && options.module <= ts_morph_1.ts.ModuleKind.NodeNext);
    return format === ts_morph_1.ts.ModuleKind.CommonJS && (!ts_morph_1.ts.isExternalModule(source.compilerNode) ||
        commonJsEmit && source.getProject().getProgram().compilerObject.getSourceFile(source.getFilePath()) === source.compilerNode);
};
const strictContext = (node) => {
    const source = node.getSourceFile();
    const options = source.getProject().getCompilerOptions();
    if (ts_morph_1.ts.isExternalModule(source.compilerNode) ||
        ts_morph_1.ts.getImpliedNodeFormatForFile(source.getFilePath(), undefined, (0, source_resolution_1.projectResolutionHost)(source.getProject()), { moduleResolution: ts_morph_1.ts.ModuleResolutionKind.NodeNext }) === ts_morph_1.ts.ModuleKind.ESNext ||
        ([ts_morph_1.ts.ScriptKind.TS, ts_morph_1.ts.ScriptKind.TSX].includes(source.getScriptKind()) && (options.alwaysStrict ?? options.strict)))
        return true;
    return [node, ...node.getAncestors()].some((ancestor) => {
        if (ts_morph_1.Node.isClassDeclaration(ancestor) || ts_morph_1.Node.isClassExpression(ancestor))
            return true;
        if (!ts_morph_1.Node.isSourceFile(ancestor) && !ts_morph_1.Node.isModuleBlock(ancestor) && !(ts_morph_1.Node.isBlock(ancestor) && ts_morph_1.Node.isFunctionLikeDeclaration(ancestor.getParent())))
            return false;
        for (const statement of ancestor.getStatements()) {
            if (!ts_morph_1.Node.isExpressionStatement(statement) || !ts_morph_1.Node.isStringLiteral(statement.getExpression()))
                return false;
            if (["\"use strict\"", "'use strict'"].includes(statement.getExpression().getText()))
                return true;
        }
        return false;
    });
};
const bindingScope = (name) => {
    const declaration = name.getParentOrThrow();
    if (wrapperRedeclaration(declaration))
        return undefined;
    if (ts_morph_1.Node.isBindingElement(declaration) && declaration.getNameNode() !== name)
        return undefined;
    if (ts_morph_1.Node.isBindingElement(declaration) || ts_morph_1.Node.isVariableDeclaration(declaration) || ts_morph_1.Node.isParameterDeclaration(declaration)) {
        if (!ts_morph_1.Node.isBindingElement(declaration) && declaration.getNameNode() !== name)
            return undefined;
        const binding = ts_morph_1.Node.isBindingElement(declaration)
            ? declaration.getFirstAncestorOrThrow((ancestor) => ts_morph_1.Node.isVariableDeclaration(ancestor) || ts_morph_1.Node.isParameterDeclaration(ancestor))
            : declaration;
        if (ts_morph_1.Node.isParameterDeclaration(binding))
            return binding.getParentOrThrow();
        if (ts_morph_1.Node.isCatchClause(binding.getParent()))
            return binding.getParentOrThrow();
        const list = binding.getFirstAncestorByKindOrThrow(ts_morph_1.SyntaxKind.VariableDeclarationList);
        if (list.getDeclarationKind() !== ts_morph_1.VariableDeclarationKind.Var)
            return lexicalScope(list);
        return functionScope(list);
    }
    if ((ts_morph_1.Node.isFunctionExpression(declaration) || ts_morph_1.Node.isClassExpression(declaration)) && declaration.getNameNode() === name)
        return declaration;
    if ((ts_morph_1.Node.isFunctionDeclaration(declaration) || ts_morph_1.Node.isClassDeclaration(declaration)) && declaration.getNameNode() === name) {
        return lexicalScope(declaration);
    }
    if (ts_morph_1.Node.isImportClause(declaration) && declaration.getDefaultImport() === name ||
        ts_morph_1.Node.isNamespaceImport(declaration) ||
        ts_morph_1.Node.isImportSpecifier(declaration) && (declaration.getAliasNode() ?? declaration.getNameNode()) === name) {
        return name.getSourceFile();
    }
    return undefined;
};
// A local binding needs an identifier outside the callee position. Avoid starting
// the checker for files whose only occurrences are bare loader calls.
const mayBindRequire = (node) => {
    if (ts_morph_1.ts.isIdentifier(node) && node.text === "require") {
        return !ts_morph_1.ts.isCallExpression(node.parent) || node.parent.expression !== node;
    }
    return ts_morph_1.ts.forEachChild(node, mayBindRequire) ?? false;
};
const localBindings = (name) => {
    const source = name.getSourceFile();
    const program = source.getProject().getProgram().compilerObject;
    if (program.getSourceFile(source.getFilePath()) === source.compilerNode) {
        return name.getSymbol()?.getDeclarations().filter((declaration) => declaration.getSourceFile() === source && !wrapperRedeclaration(declaration) &&
            ![declaration, ...declaration.getAncestors()].some((ancestor) => ts_morph_1.Node.isAmbientable(ancestor) && ancestor.isAmbient())) ?? [];
    }
    // JavaScript excluded by allowJs has no checker binding. The innermost lexical scope wins.
    const bindings = new Map();
    for (const candidate of source.getDescendantsOfKind(ts_morph_1.SyntaxKind.Identifier)) {
        if (candidate.getText() !== name.getText())
            continue;
        const scope = bindingScope(candidate);
        if (scope)
            bindings.set(scope, candidate.getParentOrThrow());
    }
    const scope = name.getFirstAncestor((ancestor) => bindings.has(ancestor));
    return scope ? [bindings.get(scope)] : [];
};
const nodeModule = (node) => ts_morph_1.Node.isStringLiteral(node) && ["module", "node:module"].includes(node.getLiteralValue());
const importsFactory = (declaration, member) => {
    const imported = declaration.getAncestors().find(ts_morph_1.Node.isImportDeclaration);
    if (imported) {
        if (imported.isTypeOnly() || !nodeModule(imported.getModuleSpecifier()))
            return false;
        return member
            ? ts_morph_1.Node.isNamespaceImport(declaration) || ts_morph_1.Node.isImportClause(declaration)
            : ts_morph_1.Node.isImportSpecifier(declaration) && !declaration.isTypeOnly() && declaration.getName() === "createRequire";
    }
    if (ts_morph_1.Node.isImportEqualsDeclaration(declaration)) {
        const reference = declaration.getModuleReference();
        return member && !declaration.isTypeOnly() && ts_morph_1.Node.isExternalModuleReference(reference) && nodeModule(reference.getExpression());
    }
    const variable = ts_morph_1.Node.isBindingElement(declaration) ? declaration.getParent().getParent() : declaration;
    if (!ts_morph_1.Node.isVariableDeclaration(variable))
        return false;
    const init = variable.getInitializer();
    if (!ts_morph_1.Node.isCallExpression(init) || !nodeModule(init.getArguments()[0]))
        return false;
    const loader = init.getExpression();
    if (!ts_morph_1.Node.isIdentifier(loader) || loader.getText() !== "require" || localBindings(loader).length)
        return false;
    return member ? declaration === variable : ts_morph_1.Node.isBindingElement(declaration) &&
        (declaration.getPropertyNameNode()?.getText() ?? declaration.getName()) === "createRequire";
};
const isNodeLoader = (binding) => {
    if (!ts_morph_1.Node.isVariableDeclaration(binding))
        return false;
    const init = binding.getInitializer();
    if (!ts_morph_1.Node.isCallExpression(init))
        return false;
    const factory = init.getExpression();
    const member = ts_morph_1.Node.isPropertyAccessExpression(factory) && factory.getName() === "createRequire";
    const local = member ? factory.getExpression() : factory;
    return ts_morph_1.Node.isIdentifier(local) && localBindings(local).some((declaration) => importsFactory(declaration, member));
};
const requireIsShadowed = (name) => {
    if (name.getAncestors().some((ancestor) => ts_morph_1.Node.isWithStatement(ancestor) &&
        ancestor.getStatement().containsRange(name.getStart(), name.getEnd()))) {
        throw new Error(`Cannot analyze require binding in ${name.getSourceFile().getFilePath()}: with statement has runtime-dependent scope.`);
    }
    const source = name.getSourceFile();
    if (!mayBindRequire(source.compilerNode))
        return false;
    const functions = source.getDescendantsOfKind(ts_morph_1.SyntaxKind.FunctionDeclaration).filter((declaration) => declaration.getName() === "require");
    for (const declaration of functions) {
        const parent = declaration.getParentOrThrow();
        if (!ts_morph_1.Node.isBlock(parent) && !ts_morph_1.Node.isModuleBlock(parent) && !ts_morph_1.Node.isSourceFile(parent) && !ts_morph_1.Node.isCaseClause(parent) && !ts_morph_1.Node.isDefaultClause(parent) &&
            functionScope(declaration).containsRange(name.getStart(), name.getEnd())) {
            throw new Error(`Cannot analyze require binding in ${source.getFilePath()}: conditional function declaration require has Annex B scope.`);
        }
    }
    const bindings = localBindings(name);
    if (bindings.length)
        return !bindings.some(isNodeLoader);
    for (const declaration of functions) {
        if (strictContext(declaration))
            continue;
        const parent = declaration.getParentOrThrow();
        const scope = functionScope(declaration);
        // Node's CommonJS wrapper already has a require parameter; Annex B cannot add a var over it.
        if (ts_morph_1.Node.isSourceFile(scope) || ts_morph_1.Node.isSourceFile(parent) ||
            ts_morph_1.Node.isBlock(parent) && ts_morph_1.Node.isFunctionLikeDeclaration(parent.getParent()))
            continue;
        if (scope.containsRange(name.getStart(), name.getEnd())) {
            throw new Error(`Cannot analyze require binding in ${source.getFilePath()}: non-strict block-level function require has Annex B scope.`);
        }
    }
    return false;
};
exports.requireIsShadowed = requireIsShadowed;
