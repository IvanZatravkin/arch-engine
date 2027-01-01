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
exports.importLiteral = void 0;
exports.collectModules = collectModules;
exports.projectModules = projectModules;
/** Purpose: Project the program's final import decisions into module sites and consumer facts. */
const node_module_1 = require("node:module");
const astNs = __importStar(require("typescript7/ast"));
const diagnostic_1 = require("../diagnostic");
const module_specifiers_1 = require("../module-specifiers");
const legacy_position_1 = require("../legacy-position");
const require_binding_1 = require("../require-binding");
const ts7_resolution_plan_1 = require("../ts7-resolution-plan");
const ts7_session_syntax_1 = require("../ts7-session-syntax");
const ts7_session_1 = require("../ts7-session");
const workspace_membership_1 = require("../workspace-membership");
const declarations_1 = require("./declarations");
const { SyntaxKind, isCallExpression, isExportDeclaration, isExternalModuleReference, isIdentifier, isImportDeclaration, isImportEqualsDeclaration, isImportTypeNode, isLiteralTypeNode, isNamedExports, isNamedImports, isStringLiteralLikeNode, } = astNs;
const { ImportKeyword, TypeKeyword } = SyntaxKind;
var require_binding_2 = require("../require-binding");
Object.defineProperty(exports, "importLiteral", { enumerable: true, get: function () { return require_binding_2.importLiteral; } });
function sitesFor(session, context, nodes, shadowedRequires) {
    const sites = [];
    const shadowed = context.collectCommonJs === false ? undefined : (0, require_binding_1.loaderBindings)(session, nodes);
    for (const node of nodes) {
        if (isImportDeclaration(node)) {
            const clause = node.importClause;
            const named = clause?.namedBindings;
            const typeOnly = clause?.phaseModifier === TypeKeyword || Boolean(clause && !clause.name &&
                named && isNamedImports(named) && named.elements.length && named.elements.every((item) => item.isTypeOnly));
            sites.push({ kind: "import", node, argument: node.moduleSpecifier, typeOnly });
        }
        else if (isExportDeclaration(node) && node.moduleSpecifier) {
            const named = node.exportClause;
            const typeOnly = node.isTypeOnly || Boolean(named && isNamedExports(named) &&
                named.elements.length && named.elements.every((item) => item.isTypeOnly));
            sites.push({ kind: "re-export", node, argument: node.moduleSpecifier, typeOnly });
        }
        else if (isCallExpression(node)) {
            const operand = node.expression;
            if (operand.kind === ImportKeyword) {
                sites.push({ kind: "dynamic-import", node, argument: node.arguments[0], typeOnly: false });
            }
            else if (context.collectCommonJs !== false && isIdentifier(operand) && operand.text === "require") {
                if (shadowed?.has(operand)) {
                    const file = context.files.relative(node.getSourceFile().fileName);
                    shadowedRequires.add(`${file}\0${node.getStart()}`);
                }
                else
                    sites.push({ kind: "require", node, argument: node.arguments[0], typeOnly: false });
            }
        }
        else if (context.collectCommonJs !== false && isImportEqualsDeclaration(node) &&
            isExternalModuleReference(node.moduleReference)) {
            sites.push({ kind: "require", node, argument: node.moduleReference.expression, typeOnly: node.isTypeOnly });
        }
        else if (context.includeTypeImportEdges && isImportTypeNode(node)) {
            const argument = isLiteralTypeNode(node.argument) ? node.argument.literal : node.argument;
            sites.push({ kind: "type-import", node, argument, typeOnly: true });
        }
    }
    return sites;
}
function collectModules(session, context, index, _answers, fingerprint) {
    return projectModules(session, context, index, { index, fingerprint });
}
function projectModules(session, context, syntax, review) {
    const host = (0, ts7_session_1.hostForSession)(session);
    if (context.files !== host.files)
        throw new Error("Module collection requires the session's snapshot.");
    const inputErrors = [];
    let packages;
    try {
        packages = (0, module_specifiers_1.declaredPackageNames)(context.files);
    }
    catch (error) {
        if (!(error instanceof SyntaxError))
            throw error;
        if (context.strict)
            throw (0, diagnostic_1.manifestParseError)("package.json", error.message);
        inputErrors.push({ detail: error.message, filePath: "package.json" });
        packages = new Set();
    }
    for (const { detail, filePath } of (0, workspace_membership_1.workspaceMembership)(context.files).inputErrors) {
        if (!inputErrors.some((entry) => entry.filePath === filePath && entry.detail === detail))
            inputErrors.push({ detail, filePath });
    }
    const files = new Map(syntax.sources.map((source, i) => [session.relative(source.fileName), i]));
    const observations = [];
    const consumers = [];
    const externalImports = [];
    const unresolvedImports = [];
    const shadowedRequires = new Set();
    const sites = sitesFor(session, context, syntax.nodes, shadowedRequires);
    const kinds = ["import", "re-export", "dynamic-import", "require", "type-import", "resource"];
    if (!review) {
        // Ordinary facts use the historical syntax-category order, with import-equals after require calls.
        const order = new Map(syntax.sources.map((source, index) => [source, index]));
        const categories = ["import", "re-export", "dynamic-import", "require", "import-equals", "type-import"];
        const rank = (site) => categories.indexOf(isImportEqualsDeclaration(site.node) ? "import-equals" : site.kind);
        sites.sort((a, b) => order.get(a.node.getSourceFile()) - order.get(b.node.getSourceFile()) || rank(a) - rank(b));
    }
    for (const { node, argument, kind, typeOnly } of sites) {
        const span = (0, ts7_session_syntax_1.syntaxPosition)(session, node);
        const { file: consumer, endLine, endColumn } = span;
        const { line, column } = review ? span : (0, legacy_position_1.legacyPosition)(node);
        const usage = argument && isStringLiteralLikeNode(argument) ? argument : undefined;
        const literal = usage?.text;
        const specifier = literal ?? argument?.getText();
        const target = usage ? (0, ts7_resolution_plan_1.resolutionFor)(host, usage) :
            { state: "dynamic", reason: "non-literal module specifier" };
        if (review) {
            const owner = (0, declarations_1.ownerOf)(review.index, node, "module");
            observations.push({
                kind: typeOnly ? "type-import" : kind === "re-export" ? "reexport" : "import",
                span, ...(owner ? { owner } : {}), ...(specifier !== undefined ? { specifier } : {}),
                text: node.getText(), fingerprint: review.fingerprint(node), target,
            });
        }
        if (target.state === "local-missing" || target.state === "dynamic" || target.state === "uncaptured") {
            if (context.strict && target.state !== "uncaptured")
                (0, module_specifiers_1.resolutionFailure)(consumer, literal);
            unresolvedImports.push({
                filePath: consumer, kind, line, typeOnly, specifier: specifier ?? "",
                ...(target.state === "uncaptured" && target.file ? { targetFile: target.file } : {}),
            });
            continue;
        }
        if (literal === undefined)
            continue;
        // Ordinary and review facts have distinct serialized field orders.
        const end = context.includeEndPositions ? { endLine, endColumn } : {};
        if (target.state === "external" || target.state === "unclassified") {
            const packageName = (0, module_specifiers_1.packageNameOf)(literal);
            const unresolved = !(0, node_module_1.isBuiltin)(literal) && (!packages.has(packageName) ||
                (!target.file && context.files.provenance.dependencyTypes === "installed"));
            const missing = unresolved ? { unresolved: true } : {};
            externalImports.push(review
                ? { consumer, kind, line, column, typeOnly, specifier: literal, ...end, packageName, ...missing }
                : { ...missing, consumer, kind, line, column, packageName, specifier: literal, typeOnly, ...end });
            continue;
        }
        if (!target.file)
            continue;
        const outOfScope = !files.has(target.file);
        const resource = !/\.[cm]?[jt]sx?$/iu.test(target.file);
        if (outOfScope && !(resource ? context.includeResourceEdges : context.includeOutOfScopeEdges))
            continue;
        const edgeKind = resource && context.includeResourceEdges ? "resource" : kind;
        const boundary = outOfScope ? { outOfScope: true } : {};
        consumers.push(review
            ? { consumer, kind: edgeKind, line, column, typeOnly, specifier: literal, ...end, target: target.file, ...boundary }
            : { consumer, kind: edgeKind, target: target.file, specifier: literal, typeOnly, line, column, ...end, ...boundary });
    }
    if (review)
        consumers.sort((a, b) => files.get(a.consumer) - files.get(b.consumer) || kinds.indexOf(a.kind) - kinds.indexOf(b.kind));
    return { observations, consumers, externalImports, unresolvedImports, inputErrors, shadowedRequires };
}
