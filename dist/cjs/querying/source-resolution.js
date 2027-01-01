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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveConsumerTarget = exports.canonicalPath = exports.declaredPackageNames = void 0;
/** Purpose: Resolve public consumer requests against the owning captured program. */
const node_path_1 = __importDefault(require("node:path"));
const ast = __importStar(require("typescript7/ast"));
const module_specifiers_1 = require("./module-specifiers");
const ts7_session_1 = require("./ts7-session");
const ts7_resolution_plan_1 = require("./ts7-resolution-plan");
var module_specifiers_2 = require("./module-specifiers");
Object.defineProperty(exports, "declaredPackageNames", { enumerable: true, get: function () { return module_specifiers_2.declaredPackageNames; } });
const canonicalPath = (files, value) => files.realpath(node_path_1.default.resolve(value));
exports.canonicalPath = canonicalPath;
const isModuleUsage = (literal) => {
    const parent = literal.parent;
    if (ast.isImportDeclaration(parent) || ast.isExportDeclaration(parent))
        return parent.moduleSpecifier === literal;
    if (ast.isModuleDeclaration(parent))
        return parent.name === literal;
    if (ast.isExternalModuleReference(parent))
        return parent.expression === literal;
    if (ast.isLiteralTypeNode(parent))
        return ast.isImportTypeNode(parent.parent);
    return ast.isCallExpression(parent) && parent.arguments[0] === literal &&
        (parent.expression.kind === ast.SyntaxKind.ImportKeyword ||
            (ast.isIdentifier(parent.expression) && parent.expression.text === "require"));
};
/** Resolve the actual usage. Only an unbound bare external has no path. */
const resolveConsumerTarget = ({ session, files, consumer, specifier, }) => {
    const host = (0, ts7_session_1.hostForSession)(session);
    if (host.files !== files)
        throw new Error("Module resolution requires the session's snapshot.");
    const file = files.relative(consumer);
    const source = file === undefined ? undefined : host.syntaxFor(file);
    if (!source || (specifier && specifier.getSourceFile() !== source)) {
        throw new Error(`Module specifier does not belong to the captured consumer: ${consumer}`);
    }
    if (!specifier || !ast.isStringLiteralLikeNode(specifier))
        return (0, module_specifiers_1.resolutionFailure)(consumer, undefined);
    if (!isModuleUsage(specifier))
        throw new Error(`Expected a module usage in consumer: ${consumer}`);
    const target = (0, ts7_resolution_plan_1.resolutionFor)(host, specifier);
    if (target.state === "local-missing" || target.state === "dynamic")
        return (0, module_specifiers_1.resolutionFailure)(consumer, specifier.text);
    return target.file === undefined ? undefined : (0, exports.canonicalPath)(files, files.absolute(target.file));
};
exports.resolveConsumerTarget = resolveConsumerTarget;
