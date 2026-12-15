"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.assembleReviewEvidence = exports.collectReviewTree = void 0;
/** Purpose: Compose canonical declaration, export, symbol, and module review evidence. */
const node_path_1 = __importDefault(require("node:path"));
const ts_morph_1 = require("ts-morph");
const content_evidence_1 = require("./content-evidence");
const declaration_evidence_1 = require("./declaration-evidence");
const export_evidence_1 = require("./export-evidence");
const module_observations_1 = require("./module-observations");
const signature_evidence_1 = require("./signature-evidence");
const source_resolution_1 = require("./source-resolution");
const symbol_observations_1 = require("./symbol-observations");
const symbols_1 = require("./symbols");
const index_1 = require("./index");
const refKey = ({ file, kind, qualifiedName, start }) => `${file}\0${start}\0${kind}\0${qualifiedName}`;
const spanOf = (node, file) => {
    const start = node.getStart();
    const end = node.getEnd();
    const source = node.getSourceFile().compilerNode;
    const startPos = source.getLineAndCharacterOfPosition(start);
    const endPos = source.getLineAndCharacterOfPosition(end);
    return {
        file, start, end,
        line: startPos.line + 1, column: startPos.character + 1,
        endLine: endPos.line + 1, endColumn: endPos.character + 1,
    };
};
const ownerOf = (node, declarationAt) => {
    for (const ancestor of node.getAncestors()) {
        const owner = declarationAt(ancestor);
        if (owner !== undefined)
            return owner;
    }
    return undefined;
};
// Type aliases and non-function variables are not owners of module sites: a require() inside
// `const x = require(...)` is a use by the enclosing file, not by `x`.
const moduleOwnerOf = (node, declarationAt) => {
    for (const ancestor of node.getAncestors()) {
        if (ts_morph_1.Node.isTypeAliasDeclaration(ancestor))
            continue;
        if (ts_morph_1.Node.isVariableDeclaration(ancestor)) {
            const initializer = ancestor.getInitializer();
            if (initializer === undefined || !(ts_morph_1.Node.isArrowFunction(initializer) || ts_morph_1.Node.isFunctionExpression(initializer)))
                continue;
        }
        const owner = declarationAt(ancestor);
        if (owner !== undefined)
            return owner;
    }
    return undefined;
};
const unavailableType = (node, file, detail) => ({
    signature: `[Signature unavailable; declared source only] ${(0, signature_evidence_1.declaredSignature)(node.compilerNode, file).signature}`,
    evidence: { basis: "compiler", detail, location: spanOf(node, file), status: "unavailable" },
});
const renderTypeSignature = (node, checker, file) => {
    const compilerNode = node.compilerNode;
    try {
        const text = checker.typeToString(checker.getTypeAtLocation(compilerNode), compilerNode, ts_morph_1.ts.TypeFormatFlags.NoTruncation).trim();
        if (text)
            return { signature: text, evidence: { basis: "compiler", location: spanOf(node, file), status: "available" } };
    }
    catch (error) {
        if (!(error instanceof RangeError))
            throw error;
        return unavailableType(node, file, `${error.name}: ${error.message}`);
    }
    return unavailableType(node, file, "Compiler returned no type signature.");
};
const renderNodeSignature = (node, checker, file) => {
    const compilerNode = node.compilerNode;
    if (ts_morph_1.ts.isFunctionLike(compilerNode))
        return (0, signature_evidence_1.renderSignature)(compilerNode, checker, file);
    if (ts_morph_1.Node.isVariableDeclaration(node) || ts_morph_1.Node.isPropertyDeclaration(node) || ts_morph_1.Node.isPropertySignature(node)) {
        const initializer = ts_morph_1.Node.isPropertySignature(node) ? undefined : node.getInitializer();
        if (initializer !== undefined && ts_morph_1.ts.isFunctionLike(initializer.compilerNode)) {
            return (0, signature_evidence_1.renderSignature)(initializer.compilerNode, checker, file);
        }
        const typeNode = node.getTypeNode();
        return typeNode !== undefined ? (0, signature_evidence_1.declaredSignature)(typeNode.compilerNode, file) : renderTypeSignature(node, checker, file);
    }
    return (0, signature_evidence_1.declaredSignature)(compilerNode, file, checker);
};
const toExportSignature = ({ signature, evidence }) => ({
    signature: evidence.status === "unavailable" ? null : signature,
    signatureEvidence: evidence,
});
const unwrapAccessRoot = (node) => {
    let current = node;
    while (ts_morph_1.Node.isPropertyAccessExpression(current) || ts_morph_1.Node.isElementAccessExpression(current))
        current = current.getExpression();
    return current;
};
const importLiteralOf = (node) => {
    const importDecl = node.getFirstAncestor(ts_morph_1.Node.isImportDeclaration);
    if (importDecl !== undefined)
        return importDecl.getModuleSpecifier();
    return node.getFirstAncestor(ts_morph_1.Node.isImportEqualsDeclaration)?.getModuleReference().asKind(ts_morph_1.SyntaxKind.ExternalModuleReference)?.getExpression();
};
const routeForNode = (operand, target, context, modulesByAbs, declaredPackages, root, compilerOptions) => {
    if (target === undefined)
        return undefined;
    const targetAbs = (0, source_resolution_1.canonicalPath)(context.files, target.getSourceFile().getFilePath());
    const targetMod = modulesByAbs.get(targetAbs);
    if (targetMod === undefined)
        return undefined;
    if (targetAbs === (0, source_resolution_1.canonicalPath)(context.files, operand.getSourceFile().getFilePath())) {
        return { specifier: "", implementationFile: targetMod.filePath, via: "local" };
    }
    for (const decl of unwrapAccessRoot(operand).getSymbol()?.getDeclarations() ?? []) {
        const literal = importLiteralOf(decl);
        if (literal === undefined || (!ts_morph_1.Node.isStringLiteral(literal) && !ts_morph_1.Node.isNoSubstitutionTemplateLiteral(literal)))
            continue;
        const resolved = (0, source_resolution_1.resolveModuleTarget)({
            compilerOptions, declaredPackages, files: context.files,
            importer: decl.getSourceFile().compilerNode, rootDirectory: context.rootDirectory, specifier: literal.compilerNode,
        });
        const entryFile = typeof resolved === "string"
            ? (modulesByAbs.get(resolved)?.filePath ?? node_path_1.default.relative(root, resolved).split(node_path_1.default.sep).join("/"))
            : undefined;
        return {
            specifier: literal.getLiteralValue(),
            ...(entryFile === undefined ? {} : { entryFile }),
            implementationFile: targetMod.filePath,
            via: entryFile === undefined ? "unknown" : entryFile === targetMod.filePath ? "direct" : "reexport",
        };
    }
    return { specifier: "", implementationFile: targetMod.filePath, via: "unknown" };
};
const workerEntrySpecifier = (node, modulesByAbs, files) => {
    if (!ts_morph_1.Node.isNewExpression(node))
        return undefined;
    const expr = node.getExpression();
    if (!ts_morph_1.Node.isIdentifier(expr) || (expr.getText() !== "Worker" && expr.getText() !== "SharedWorker"))
        return undefined;
    const url = node.getArguments()[0];
    if (!ts_morph_1.Node.isNewExpression(url))
        return undefined;
    const urlExpr = url.getExpression();
    if (!ts_morph_1.Node.isIdentifier(urlExpr) || urlExpr.getText() !== "URL" || url.getArguments().length !== 2)
        return undefined;
    const isCaptured = (identifier) => (identifier.getSymbol()?.getDeclarations() ?? [])
        .some((decl) => modulesByAbs.has((0, source_resolution_1.canonicalPath)(files, decl.getSourceFile().getFilePath())));
    if (isCaptured(expr) || isCaptured(urlExpr))
        return undefined;
    const [specifier, base] = url.getArguments();
    if (specifier === undefined || base === undefined || (!ts_morph_1.Node.isStringLiteral(specifier) && !ts_morph_1.Node.isNoSubstitutionTemplateLiteral(specifier))) {
        return undefined;
    }
    if (!ts_morph_1.Node.isPropertyAccessExpression(base) || base.getName() !== "url")
        return undefined;
    const meta = base.getExpression();
    if (!ts_morph_1.Node.isMetaProperty(meta) || meta.getKeywordToken() !== ts_morph_1.SyntaxKind.ImportKeyword)
        return undefined;
    const text = specifier.getLiteralValue();
    return /^\.{1,2}\/[^\\?#]+$/u.test(text) ? text : undefined;
};
const collectDynamicBoundaries = (sourceFiles, modulesByAbs, files, declarationAt, root) => {
    const boundaries = [];
    const pattern = /(?:\.|^)(?:postMessage|addEventListener|emit|dispatch|subscribe|autorun|reaction|observe|Worker|SharedWorker)$/u;
    for (const source of sourceFiles) {
        const file = (0, symbols_1.projectPath)(source, root);
        for (const node of [...source.getDescendantsOfKind(ts_morph_1.SyntaxKind.CallExpression), ...source.getDescendantsOfKind(ts_morph_1.SyntaxKind.NewExpression)]) {
            const label = node.getExpression().getText();
            if (!pattern.test(label))
                continue;
            const worker = label === "Worker" || label === "SharedWorker";
            const specifier = worker ? workerEntrySpecifier(node, modulesByAbs, files) : undefined;
            const owner = ownerOf(node, declarationAt);
            boundaries.push({
                span: spanOf(node, file), ...(owner === undefined ? {} : { owner }), label,
                ...(worker ? { workerEntry: specifier === undefined ? null : { specifier } } : {}),
            });
        }
    }
    return boundaries;
};
const buildReviewEvidence = (context, modules, sourceFiles, moduleSites, shadowedRequires, associations) => {
    const project = (0, index_1.requireQueryProject)(context);
    const checker = project.getTypeChecker().compilerObject;
    const compilerOptions = project.getCompilerOptions();
    const root = (0, source_resolution_1.canonicalPath)(context.files, context.rootDirectory);
    const modulesByAbs = new Map(modules.map((module) => [module.absolutePath, module]));
    let declaredPackages;
    try {
        declaredPackages = (0, source_resolution_1.declaredPackageNames)(context.files);
    }
    catch (error) {
        if (!(error instanceof SyntaxError))
            throw error;
        declaredPackages = new Set();
    }
    const nodeByRef = new Map();
    for (const source of sourceFiles.values()) {
        source.forEachDescendant((node) => {
            const ref = associations.declarationAt(node);
            if (ref !== undefined && !nodeByRef.has(refKey(ref)))
                nodeByRef.set(refKey(ref), node);
        });
    }
    const renderedByRef = new Map();
    const declarations = associations.declarations.map((decl) => {
        const node = nodeByRef.get(refKey(decl.ref));
        const rendered = node === undefined
            ? { signature: "", evidence: { basis: "declared", location: { file: decl.ref.file, line: 1, column: 1, endLine: 1, endColumn: 1, start: decl.ref.start, end: decl.ref.start }, status: "unavailable", detail: "Declaration node unavailable." } }
            : renderNodeSignature(node, checker, decl.ref.file);
        renderedByRef.set(refKey(decl.ref), rendered);
        const text = node === undefined ? "" : (0, content_evidence_1.printNode)(node.compilerNode).trim();
        return {
            ref: decl.ref,
            location: node === undefined ? rendered.evidence.location : spanOf(node, decl.ref.file),
            ...(decl.owner === undefined ? {} : { owner: decl.owner }),
            ...(decl.component ? { component: true } : {}),
            ...(decl.callable ? { callable: true } : {}),
            ...(decl.typeOnly ? { typeOnly: true } : {}),
            signature: rendered.signature, signatureEvidence: [rendered.evidence], fingerprint: (0, content_evidence_1.semanticFingerprint)(text),
        };
    });
    const moduleEntries = modules.map((module) => {
        const source = sourceFiles.get(module.absolutePath);
        if (source === undefined)
            throw new Error(`Checked source is not loaded: ${module.filePath}`);
        const fullText = source.getFullText();
        const exports = (0, export_evidence_1.collectModuleExportEvidence)(source, associations.declarationAt, (target) => {
            const ref = associations.declarationAt(target);
            const cached = ref === undefined ? undefined : renderedByRef.get(refKey(ref));
            if (cached !== undefined)
                return toExportSignature(cached);
            return ts_morph_1.Node.isNode(target) ? toExportSignature(renderNodeSignature(target, checker, module.filePath)) : { signature: null };
        }).map(({ name, target, signature, signatureEvidence }) => ({
            name, ...(target === undefined ? {} : { target }), signature,
            ...(signatureEvidence === undefined ? {} : { signatureEvidence }),
        }));
        return {
            file: module.filePath,
            lines: source.compilerNode.getLineAndCharacterOfPosition(fullText.length).line + 1,
            semanticFingerprint: (0, content_evidence_1.semanticFingerprint)(fullText),
            exports,
        };
    });
    const moduleSiteKeys = new Set(moduleSites.map(({ span }) => `${span.file}\0${span.start}`));
    const rawSymbols = (0, symbol_observations_1.collectSymbolObservations)(sourceFiles.values(), {
        rootDirectory: root, declarationFor: (node) => associations.declarationAt(node),
        print: (node) => (0, content_evidence_1.printNode)(node.compilerNode).trim(), fingerprint: (text) => (0, content_evidence_1.semanticFingerprint)(text),
        routeFor: (operand, target) => routeForNode(operand, target, context, modulesByAbs, declaredPackages, root, compilerOptions),
    });
    const symbolSites = rawSymbols.flatMap((site) => {
        if (site.kind !== "call" || site.operand !== "require")
            return [site];
        const key = `${site.span.file}\0${site.span.start}`;
        if (shadowedRequires.has(key))
            return [{ ...site, requireIsShadowed: true }];
        return moduleSiteKeys.has(key) ? [] : [site];
    });
    const diagnostics = project.getProgram().getSyntacticDiagnostics().map(({ compilerObject: item }) => {
        const file = context.files.relative(item.file.fileName);
        const line = item.file.getLineAndCharacterOfPosition(item.start).line + 1;
        return `${file ?? "<project>"}:${line}: TS${item.code}: ${ts_morph_1.ts.flattenDiagnosticMessageText(item.messageText, " ")}`;
    });
    return {
        modules: moduleEntries, declarations, moduleSites, symbolSites,
        dynamicBoundaries: collectDynamicBoundaries(sourceFiles.values(), modulesByAbs, context.files, associations.declarationAt, root),
        diagnostics,
        ...(compilerOptions.baseUrl !== undefined ? { baseUrlCompatibility: "typescript-5.9" } : {}),
    };
};
/** Collect both legacy module facts and review evidence in one declaration/module pass. */
const collectReviewTree = (context, modules, sourceFiles) => {
    const root = (0, source_resolution_1.canonicalPath)(context.files, context.rootDirectory);
    const associations = (0, declaration_evidence_1.collectDeclarationAssociations)(sourceFiles.values(), root);
    const moduleResult = (0, module_observations_1.collectModuleObservations)(context, modules, sourceFiles, (node) => moduleOwnerOf(node, associations.declarationAt));
    return {
        ...moduleResult,
        typescriptEvidence: buildReviewEvidence(context, modules, sourceFiles, moduleResult.observations, moduleResult.shadowedRequires, associations),
    };
};
exports.collectReviewTree = collectReviewTree;
/** Assemble TypeScript review evidence from collected modules and optional pre-collected module sites. */
const assembleReviewEvidence = (context, modules, sourceFiles, moduleSites, shadowedRequires) => {
    if (moduleSites === undefined)
        return (0, exports.collectReviewTree)(context, modules, sourceFiles).typescriptEvidence;
    const associations = (0, declaration_evidence_1.collectDeclarationAssociations)(sourceFiles.values(), (0, source_resolution_1.canonicalPath)(context.files, context.rootDirectory));
    return buildReviewEvidence(context, modules, sourceFiles, moduleSites, shadowedRequires ?? new Set(), associations);
};
exports.assembleReviewEvidence = assembleReviewEvidence;
