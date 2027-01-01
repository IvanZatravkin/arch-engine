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
exports.semanticFingerprint = exports.semanticSyntax = exports.printNode = void 0;
/** Purpose: Provide AST-backed semantic syntax scanning and printer helpers. */
const ast = __importStar(require("typescript7/ast"));
const content_1 = require("./ts7-evidence/content");
const ts7_session_1 = require("./ts7-session");
const ts7_session_syntax_1 = require("./ts7-session-syntax");
const languageVariant = (variant) => variant === true || variant === ast.LanguageVariant.JSX ? ast.LanguageVariant.JSX : ast.LanguageVariant.Standard;
/** Only the session that owns a node can submit it to its native printer. */
const printNode = (session, node) => {
    session.positionOf(node);
    const { printer } = (0, ts7_session_1.hostForSession)(session).api;
    return ast.isSourceFile(node) ? printer.printFile(node) : printer.printNode(node);
};
exports.printNode = printNode;
/** Collect AST-classified literal spans and ASI boundaries for a source string or file. */
const semanticSyntax = (input, variant = ast.LanguageVariant.Standard) => {
    if (typeof input !== "string")
        return (0, content_1.sourceSyntax)(input);
    const jsx = languageVariant(variant) === ast.LanguageVariant.JSX;
    return (0, ts7_session_syntax_1.withSyntaxSource)(input, jsx ? ast.ScriptKind.TSX : ast.ScriptKind.TS, content_1.sourceSyntax);
};
exports.semanticSyntax = semanticSyntax;
/** A null syntax argument requests the lexical fallback without starting a parser. */
const semanticFingerprint = (text, variant = ast.LanguageVariant.Standard, syntax = (0, exports.semanticSyntax)(text, variant)) => (0, content_1.scanContent)(text, languageVariant(variant), syntax)(0, text.length, true);
exports.semanticFingerprint = semanticFingerprint;
