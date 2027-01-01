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
exports.sourceSyntax = sourceSyntax;
exports.scanContent = scanContent;
exports.contentIndex = contentIndex;
/** Purpose: Hash source ranges using token boundaries from the same syntax tree as the checker. */
const node_crypto_1 = require("node:crypto");
const astNs = __importStar(require("typescript7/ast"));
const ast_1 = require("typescript7/ast");
const { createScanner, isJsxText, isRegularExpressionLiteral, isSourceFile, isStatement } = astNs;
const regexPreceders = new Set([
    ast_1.SyntaxKind.SemicolonToken,
    ast_1.SyntaxKind.OpenBraceToken,
    ast_1.SyntaxKind.OpenParenToken,
    ast_1.SyntaxKind.OpenBracketToken,
    ast_1.SyntaxKind.CommaToken,
    ast_1.SyntaxKind.ColonToken,
    ast_1.SyntaxKind.EqualsToken,
    ast_1.SyntaxKind.PlusToken,
    ast_1.SyntaxKind.MinusToken,
    ast_1.SyntaxKind.AsteriskToken,
    ast_1.SyntaxKind.AsteriskAsteriskToken,
    ast_1.SyntaxKind.PercentToken,
    ast_1.SyntaxKind.LessThanToken,
    ast_1.SyntaxKind.GreaterThanToken,
    ast_1.SyntaxKind.LessThanEqualsToken,
    ast_1.SyntaxKind.GreaterThanEqualsToken,
    ast_1.SyntaxKind.EqualsEqualsToken,
    ast_1.SyntaxKind.ExclamationEqualsToken,
    ast_1.SyntaxKind.EqualsEqualsEqualsToken,
    ast_1.SyntaxKind.ExclamationEqualsEqualsToken,
    ast_1.SyntaxKind.LessThanLessThanToken,
    ast_1.SyntaxKind.GreaterThanGreaterThanToken,
    ast_1.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
    ast_1.SyntaxKind.AmpersandToken,
    ast_1.SyntaxKind.BarToken,
    ast_1.SyntaxKind.CaretToken,
    ast_1.SyntaxKind.AmpersandAmpersandToken,
    ast_1.SyntaxKind.BarBarToken,
    ast_1.SyntaxKind.QuestionQuestionToken,
    ast_1.SyntaxKind.EqualsGreaterThanToken,
    ast_1.SyntaxKind.ReturnKeyword,
    ast_1.SyntaxKind.ThrowKeyword,
    ast_1.SyntaxKind.CaseKeyword,
    ast_1.SyntaxKind.ElseKeyword,
    ast_1.SyntaxKind.DoKeyword,
    ast_1.SyntaxKind.InKeyword,
    ast_1.SyntaxKind.InstanceOfKeyword,
    ast_1.SyntaxKind.OfKeyword,
    ast_1.SyntaxKind.DeleteKeyword,
    ast_1.SyntaxKind.TypeOfKeyword,
    ast_1.SyntaxKind.VoidKeyword,
    ast_1.SyntaxKind.AwaitKeyword,
    ast_1.SyntaxKind.YieldKeyword,
    ast_1.SyntaxKind.ExclamationToken,
    ast_1.SyntaxKind.QuestionToken,
]);
const cache = new WeakMap();
class Syntax {
    regexSpans = [];
    jsxTextSpans = [];
    ends = new Set();
    add(node) {
        if (isRegularExpressionLiteral(node))
            this.regexSpans.push([node.getStart(), node.end]);
        // JSX whitespace and comment-like sequences are text, including trivia before getStart().
        if (isJsxText(node))
            this.jsxTextSpans.push([node.pos, node.end]);
        if (isStatement(node))
            this.ends.add(node.end);
    }
    finish(source) {
        const syntax = {
            regexSpans: this.regexSpans.sort(([a], [b]) => a - b),
            statementEnds: [...this.ends].sort((a, b) => a - b),
            ...(this.jsxTextSpans.length ? { jsxTextSpans: this.jsxTextSpans } : {}),
        };
        cache.set(source, syntax);
        return syntax;
    }
}
function sourceSyntax(source) {
    const cached = cache.get(source);
    if (cached)
        return cached;
    const syntax = new Syntax();
    const visit = (node) => {
        syntax.add(node);
        node.forEachChild(visit);
    };
    visit(source);
    return syntax.finish(source);
}
function scanContent(text, variant, syntax) {
    const scanner = createScanner(true, variant, text);
    const tokens = [];
    const ends = new Set(syntax?.statementEnds);
    const jsx = new Map(syntax?.jsxTextSpans);
    const braces = [];
    let previous = ast_1.SyntaxKind.SemicolonToken;
    let regexIndex = 0;
    for (;;) {
        // Consume these spans before scan() can skip comment-like text or a run of spaces.
        const pos = scanner.getTokenEnd();
        const jsxEnd = jsx.get(pos);
        if (jsxEnd !== undefined && jsxEnd > pos && jsxEnd <= text.length) {
            tokens.push({ start: pos, end: jsxEnd, value: `${ast_1.SyntaxKind.JsxText}:${text.slice(pos, jsxEnd)}` });
            scanner.resetTokenState(jsxEnd);
            continue;
        }
        let kind = scanner.scan();
        if (kind === ast_1.SyntaxKind.EndOfFile)
            break;
        const start = scanner.getTokenStart();
        if (syntax) {
            while (regexIndex < syntax.regexSpans.length && syntax.regexSpans[regexIndex][0] < start)
                regexIndex++;
            if (syntax.regexSpans[regexIndex]?.[0] === start)
                kind = scanner.reScanSlashToken();
        }
        else if ((kind === ast_1.SyntaxKind.SlashToken || kind === ast_1.SyntaxKind.SlashEqualsToken) && regexPreceders.has(previous)) {
            kind = scanner.reScanSlashToken();
        }
        if (kind === ast_1.SyntaxKind.CloseBraceToken && braces.pop())
            kind = scanner.reScanTemplateToken(false);
        if (kind === ast_1.SyntaxKind.OpenBraceToken)
            braces.push(false);
        if (kind === ast_1.SyntaxKind.TemplateHead || kind === ast_1.SyntaxKind.TemplateMiddle)
            braces.push(true);
        if (kind === ast_1.SyntaxKind.PrivateIdentifier && scanner.getTokenEnd() === start)
            kind = scanner.reScanHashToken();
        tokens.push({ start, end: scanner.getTokenEnd(), value: `${kind}:${scanner.getTokenText()}` });
        previous = kind;
    }
    return (start, end, statement) => {
        let low = 0;
        let high = tokens.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (tokens[middle].start < start)
                low = middle + 1;
            else
                high = middle;
        }
        const values = [];
        for (let i = low; i < tokens.length && tokens[i].end <= end; i++) {
            const token = tokens[i];
            values.push(token.value);
            // Keep ASI inside the range. In `return f()` the last token also ends the
            // enclosing return statement, which belongs to the caller, outside the call.
            if ((token.end < end || statement) && ends.has(token.end))
                values.push("statement-boundary");
        }
        return (0, node_crypto_1.createHash)("sha256").update(values.join("\0")).digest("hex");
    };
}
function contentIndex(index) {
    const syntax = new Map(index.sources.map((source) => [source, new Syntax()]));
    for (const node of index.nodes)
        syntax.get(node.getSourceFile()).add(node);
    const files = new Map(index.sources.map((source) => [
        source, scanContent(source.text, source.languageVariant, syntax.get(source).finish(source)),
    ]));
    return (node) => {
        const source = node.getSourceFile();
        const start = isSourceFile(node) ? 0 : node.getStart(source);
        return files.get(source)(start, node.end, isStatement(node) || isSourceFile(node));
    };
}
