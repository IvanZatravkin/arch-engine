"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectModuleObservations = void 0;
/** Purpose: Collect source-spanned module observations and legacy consumer/error facts. */
const node_module_1 = require("node:module");
const node_path_1 = __importDefault(require("node:path"));
const ts_morph_1 = require("ts-morph");
const content_evidence_1 = require("./content-evidence");
const diagnostic_1 = require("./diagnostic");
const require_binding_1 = require("./require-binding");
const source_resolution_1 = require("./source-resolution");
const index_1 = require("./index");
const workspace_membership_1 = require("./workspace-membership");
const importIsTypeOnly = (declaration) => declaration.isTypeOnly() ||
    (declaration.getDefaultImport() === undefined &&
        declaration.getNamespaceImport() === undefined &&
        declaration.getNamedImports().length > 0 &&
        declaration.getNamedImports().every((item) => item.isTypeOnly()));
const exportIsTypeOnly = (declaration) => declaration.isTypeOnly() ||
    (declaration.getNamedExports().length > 0 && declaration.getNamedExports().every((item) => item.isTypeOnly()));
const moduleLiteral = (node) => ts_morph_1.Node.isStringLiteral(node) || ts_morph_1.Node.isNoSubstitutionTemplateLiteral(node) ? node : undefined;
const toPosixRelative = (root, target) => node_path_1.default.relative(root, target).split(node_path_1.default.sep).join("/");
const pathMappingMatch = (specifier, pattern) => {
    const wildcard = pattern.indexOf("*");
    if (wildcard < 0)
        return pattern === specifier ? "" : undefined;
    const prefix = pattern.slice(0, wildcard);
    const suffix = pattern.slice(wildcard + 1);
    return specifier.startsWith(prefix) && specifier.endsWith(suffix) && specifier.length >= prefix.length + suffix.length
        ? specifier.slice(prefix.length, specifier.length - suffix.length)
        : undefined;
};
const localMissingTarget = (specifier, absoluteImporter, compilerOptions, root, files) => {
    let inventory;
    const captured = (candidate) => {
        inventory ??= new Set([...files.listFiles(), ...files.provenance.limits.map(({ path: filePath }) => filePath)]);
        return (0, source_resolution_1.isCapturedFile)(inventory, candidate);
    };
    const plain = (0, source_resolution_1.missingPlainSpecifier)(specifier, node_path_1.default.dirname(absoluteImporter), root, captured);
    const matched = Object.entries(compilerOptions.paths ?? {})
        .filter(([pattern]) => pathMappingMatch(plain, pattern) !== undefined)
        .sort(([a], [b]) => Number(b === plain) - Number(a === plain) || b.indexOf("*") - a.indexOf("*"));
    if (matched.length > 0) {
        const [pattern, targets] = matched[0];
        const match = pathMappingMatch(plain, pattern);
        const base = node_path_1.default.resolve(root, typeof compilerOptions.pathsBasePath === "string"
            ? compilerOptions.pathsBasePath
            : compilerOptions.baseUrl ?? root);
        return {
            state: "local-missing",
            candidates: targets.map((target) => toPosixRelative(root, node_path_1.default.resolve(base, target.replace("*", match)))),
            reason: `tsconfig paths: ${pattern}`,
        };
    }
    if (plain.startsWith(".") || plain.startsWith("/")) {
        const target = plain.startsWith("/") ? node_path_1.default.resolve(root, plain.slice(1)) : node_path_1.default.resolve(node_path_1.default.dirname(absoluteImporter), plain);
        return { state: "local-missing", candidates: [toPosixRelative(root, target)], reason: "relative/absolute project import" };
    }
    if (plain.startsWith("#")) {
        return { state: "local-missing", candidates: [], reason: "package-private import requires captured package imports mapping" };
    }
    if (typeof compilerOptions.baseUrl === "string") {
        const candidate = toPosixRelative(root, node_path_1.default.resolve(root, compilerOptions.baseUrl, plain));
        if (captured(candidate)) {
            return { state: "local-missing", candidates: [candidate], reason: "baseUrl target present in inventory but unavailable to compiler" };
        }
    }
    return { state: "local-missing", candidates: [], reason: "module target did not resolve" };
};
const moduleSpecifiers = (source, filePath, { collectCommonJs = true, includeTypeImportEdges = false }, shadowedRequires) => {
    const site = (node, kind, specifier, typeOnly = false) => ({
        node, kind, specifier, typeOnly,
        line: node.getStartLineNumber(),
        column: node.getStart() - node.getStartLinePos() + 1,
    });
    const imports = [], exports = [], dynamic = [];
    const requires = [], equals = [], typeImports = [];
    source.forEachDescendant((node) => {
        if (ts_morph_1.Node.isImportDeclaration(node)) {
            imports.push(site(node, "import", node.getModuleSpecifier(), importIsTypeOnly(node)));
        }
        else if (ts_morph_1.Node.isExportDeclaration(node)) {
            const specifier = node.getModuleSpecifier();
            if (specifier)
                exports.push(site(node, "re-export", specifier, exportIsTypeOnly(node)));
        }
        else if (ts_morph_1.Node.isCallExpression(node)) {
            const expression = node.getExpression();
            if (expression.getKind() === ts_morph_1.SyntaxKind.ImportKeyword) {
                dynamic.push(site(node, "dynamic-import", node.getArguments()[0]));
            }
            else if (collectCommonJs && ts_morph_1.Node.isIdentifier(expression) && expression.getText() === "require") {
                if ((0, require_binding_1.requireIsShadowed)(expression))
                    shadowedRequires.add(`${filePath}\0${node.getStart()}`);
                else
                    requires.push(site(node, "require", node.getArguments()[0]));
            }
        }
        else if (collectCommonJs && ts_morph_1.Node.isImportEqualsDeclaration(node)) {
            const literal = moduleLiteral(node.getModuleReference().asKind(ts_morph_1.SyntaxKind.ExternalModuleReference)?.getExpression());
            if (literal)
                equals.push(site(node, "require", literal, node.isTypeOnly()));
        }
        else if (includeTypeImportEdges && ts_morph_1.Node.isImportTypeNode(node)) {
            const argument = node.getArgument();
            typeImports.push(site(node, "type-import", ts_morph_1.Node.isLiteralTypeNode(argument) ? argument.getLiteral() : argument, true));
        }
    });
    return [...imports, ...exports, ...dynamic, ...requires, ...equals, ...typeImports];
};
/** Syntax categories are collected separately; observations are reported in the order they appear in source. */
const sortFromIndex = (list, from) => {
    const tail = list.splice(from).sort((a, b) => a.span.start - b.span.start);
    for (const item of tail)
        list.push(item);
};
const observationKind = (kind, typeOnly) => kind === "type-import" || typeOnly ? "type-import" : kind === "re-export" ? "reexport" : "import";
const collectModuleObservations = (context, modules, sourceFiles, ownerAt) => {
    const root = (0, source_resolution_1.canonicalPath)(context.files, context.rootDirectory);
    const byPath = new Map(modules.map((module) => [module.absolutePath, module]));
    const compilerOptions = (0, index_1.requireQueryProject)(context).getCompilerOptions();
    const inputErrors = [];
    let declaredPackages;
    try {
        declaredPackages = (0, source_resolution_1.declaredPackageNames)(context.files);
    }
    catch (error) {
        if (!(error instanceof SyntaxError))
            throw error;
        if (context.strict)
            throw (0, diagnostic_1.manifestParseError)("package.json", error.message);
        declaredPackages = new Set();
        inputErrors.push({ detail: error.message, filePath: "package.json" });
    }
    const membership = (0, workspace_membership_1.workspaceMembership)(context.files);
    const host = (0, source_resolution_1.moduleResolutionHostWithOmissions)(context.files, context.rootDirectory);
    const omittedPaths = new Set(context.files.provenance.limits.map(({ path: file }) => (0, source_resolution_1.canonicalPath)(context.files, node_path_1.default.join(context.rootDirectory, file))));
    for (const { detail, filePath } of membership.inputErrors) {
        if (!inputErrors.some((entry) => entry.filePath === filePath && entry.detail === detail)) {
            inputErrors.push({ detail, filePath });
        }
    }
    const observations = [];
    const consumers = [];
    const externalImports = [];
    const unresolvedImports = [];
    const shadowedRequires = new Set();
    for (const consumer of modules) {
        const source = sourceFiles.get(consumer.absolutePath);
        if (source === undefined)
            throw new Error(`Checked source is not loaded: ${consumer.filePath}`);
        const firstObservation = observations.length;
        for (const site of moduleSpecifiers(source, consumer.filePath, context, shadowedRequires)) {
            const literal = moduleLiteral(site.specifier);
            const literalText = literal?.getLiteralValue();
            const specifier = literalText ?? site.specifier?.getText();
            const resolved = (0, source_resolution_1.resolveModuleTarget)({
                compilerOptions, declaredPackages, files: context.files,
                importer: source.compilerNode, membership, rootDirectory: context.rootDirectory, specifier: literal?.compilerNode,
            }, host);
            const dependency = typeof resolved === "string" ? byPath.get(resolved) : undefined;
            const targetPath = typeof resolved === "string" ? toPosixRelative(root, resolved) : undefined;
            const omitted = dependency === undefined && typeof resolved === "string" && omittedPaths.has(resolved);
            const external = typeof resolved === "string" && targetPath !== undefined &&
                (targetPath === ".." || targetPath.startsWith("../") || node_path_1.default.isAbsolute(targetPath) ||
                    targetPath.split("/").includes("node_modules"));
            let target;
            if (dependency !== undefined) {
                target = { state: "internal", file: dependency.filePath };
            }
            else if (omitted && typeof resolved === "string" && /\.[cm]?[jt]sx?$/iu.test(resolved)) {
                target = { state: "uncaptured", ...(targetPath === undefined ? {} : { file: targetPath }) };
            }
            else if (typeof resolved === "string" && targetPath !== undefined) {
                target = { state: external ? "external" : "internal", file: targetPath };
            }
            else if (resolved === null) {
                target = literal === undefined || specifier === undefined
                    ? { state: "dynamic", reason: "non-literal module specifier" }
                    : (0, source_resolution_1.ambiguousWorkspaceTarget)(specifier, membership.ambiguous) ??
                        localMissingTarget(specifier, source.getFilePath(), compilerOptions, root, context.files);
            }
            else if (specifier !== undefined && (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("#"))) {
                target = localMissingTarget(specifier, source.getFilePath(), compilerOptions, root, context.files);
            }
            else if (specifier !== undefined && ((0, node_module_1.isBuiltin)(specifier) || declaredPackages.has((0, source_resolution_1.packageNameOf)(specifier)))) {
                target = { state: "external", reason: (0, node_module_1.isBuiltin)(specifier) ? "Node built-in" : "declared package" };
            }
            else {
                target = { state: "unclassified", reason: "bare module has no captured resolution or declaration" };
            }
            const endPos = source.compilerNode.getLineAndCharacterOfPosition(site.node.getEnd());
            const end = context.includeEndPositions ? { endLine: endPos.line + 1, endColumn: endPos.character + 1 } : {};
            const text = (0, content_evidence_1.printNode)(site.node.compilerNode).trim();
            const owner = ownerAt?.(site.node);
            observations.push({
                kind: observationKind(site.kind, site.typeOnly),
                span: {
                    file: consumer.filePath, line: site.line, column: site.column,
                    endLine: endPos.line + 1, endColumn: endPos.character + 1,
                    start: site.node.getStart(), end: site.node.getEnd(),
                },
                ...(owner === undefined ? {} : { owner }),
                ...(specifier === undefined ? {} : { specifier }),
                text, fingerprint: (0, content_evidence_1.semanticFingerprint)(text), target,
            });
            if (resolved === null) {
                if (context.strict)
                    return (0, source_resolution_1.resolutionFailure)(consumer.filePath, literalText);
                unresolvedImports.push({ filePath: consumer.filePath, kind: site.kind, line: site.line, specifier: specifier ?? "" });
                continue;
            }
            const packageName = literalText === undefined ? undefined : (0, source_resolution_1.externalPackageName)(literalText, resolved, root);
            if (packageName !== undefined && literal !== undefined) {
                const unresolved = !(0, node_module_1.isBuiltin)(literal.getLiteralValue()) &&
                    (!declaredPackages.has(packageName) || (resolved === undefined && context.files.provenance.dependencyTypes === "installed"));
                externalImports.push({
                    ...(unresolved ? { unresolved: true } : {}),
                    consumer: consumer.filePath, kind: site.kind, line: site.line, column: site.column,
                    packageName, specifier: literal.getLiteralValue(), typeOnly: site.typeOnly, ...end,
                });
                continue;
            }
            if (typeof resolved !== "string" || literal === undefined)
                continue;
            if (dependency === undefined && omitted) {
                const targetFile = context.files.relative(resolved);
                if (targetFile !== undefined) {
                    unresolvedImports.push({
                        filePath: consumer.filePath, kind: site.kind, line: site.line,
                        specifier: literal.getLiteralValue(), targetFile, typeOnly: site.typeOnly,
                    });
                }
                continue;
            }
            if (dependency === undefined && !context.includeOutOfScopeEdges && !context.includeResourceEdges)
                continue;
            const targetFile = dependency?.filePath ?? targetPath;
            const resource = !/\.[cm]?[jt]sx?$/iu.test(targetFile);
            if (dependency === undefined && (!(resource ? context.includeResourceEdges : context.includeOutOfScopeEdges) ||
                external || !context.files.fileExists(resolved)))
                continue;
            consumers.push({
                consumer: consumer.filePath, kind: resource && context.includeResourceEdges ? "resource" : site.kind,
                target: targetFile, specifier: literal.getLiteralValue(), typeOnly: site.typeOnly,
                line: site.line, column: site.column, ...end, ...(dependency === undefined ? { outOfScope: true } : {}),
            });
        }
        sortFromIndex(observations, firstObservation);
    }
    return { observations, consumers, externalImports, inputErrors, unresolvedImports, shadowedRequires };
};
exports.collectModuleObservations = collectModuleObservations;
