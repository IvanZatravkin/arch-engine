"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.semanticFingerprint = exports.semanticSyntax = exports.printNode = void 0;
/** Purpose: Provide AST-backed semantic syntax scanning and printer helpers. */
const node_crypto_1 = require("node:crypto");
const ts_morph_1 = require("ts-morph");
const regexPreceders = new Set([
    ts_morph_1.ts.SyntaxKind.SemicolonToken,
    ts_morph_1.ts.SyntaxKind.OpenBraceToken,
    ts_morph_1.ts.SyntaxKind.OpenParenToken,
    ts_morph_1.ts.SyntaxKind.OpenBracketToken,
    ts_morph_1.ts.SyntaxKind.CommaToken,
    ts_morph_1.ts.SyntaxKind.ColonToken,
    ts_morph_1.ts.SyntaxKind.FirstAssignment,
    ts_morph_1.ts.SyntaxKind.PlusToken,
    ts_morph_1.ts.SyntaxKind.MinusToken,
    ts_morph_1.ts.SyntaxKind.AsteriskToken,
    ts_morph_1.ts.SyntaxKind.AsteriskAsteriskToken,
    ts_morph_1.ts.SyntaxKind.PercentToken,
    ts_morph_1.ts.SyntaxKind.LessThanToken,
    ts_morph_1.ts.SyntaxKind.GreaterThanToken,
    ts_morph_1.ts.SyntaxKind.LessThanEqualsToken,
    ts_morph_1.ts.SyntaxKind.GreaterThanEqualsToken,
    ts_morph_1.ts.SyntaxKind.EqualsEqualsToken,
    ts_morph_1.ts.SyntaxKind.ExclamationEqualsToken,
    ts_morph_1.ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts_morph_1.ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts_morph_1.ts.SyntaxKind.LessThanLessThanToken,
    ts_morph_1.ts.SyntaxKind.GreaterThanGreaterThanToken,
    ts_morph_1.ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
    ts_morph_1.ts.SyntaxKind.AmpersandToken,
    ts_morph_1.ts.SyntaxKind.BarToken,
    ts_morph_1.ts.SyntaxKind.CaretToken,
    ts_morph_1.ts.SyntaxKind.AmpersandAmpersandToken,
    ts_morph_1.ts.SyntaxKind.BarBarToken,
    ts_morph_1.ts.SyntaxKind.QuestionQuestionToken,
    ts_morph_1.ts.SyntaxKind.EqualsGreaterThanToken,
    ts_morph_1.ts.SyntaxKind.ReturnKeyword,
    ts_morph_1.ts.SyntaxKind.ThrowKeyword,
    ts_morph_1.ts.SyntaxKind.CaseKeyword,
    ts_morph_1.ts.SyntaxKind.ElseKeyword,
    ts_morph_1.ts.SyntaxKind.DoKeyword,
    ts_morph_1.ts.SyntaxKind.InKeyword,
    ts_morph_1.ts.SyntaxKind.InstanceOfKeyword,
    ts_morph_1.ts.SyntaxKind.OfKeyword,
    ts_morph_1.ts.SyntaxKind.DeleteKeyword,
    ts_morph_1.ts.SyntaxKind.TypeOfKeyword,
    ts_morph_1.ts.SyntaxKind.VoidKeyword,
    ts_morph_1.ts.SyntaxKind.AwaitKeyword,
    ts_morph_1.ts.SyntaxKind.YieldKeyword,
    ts_morph_1.ts.SyntaxKind.ExclamationToken,
    ts_morph_1.ts.SyntaxKind.QuestionToken,
]);
const isJsxVariant = (variant) => variant === true || variant === ts_morph_1.ts.LanguageVariant.JSX;
const toLanguageVariant = (variant) => isJsxVariant(variant) ? ts_morph_1.ts.LanguageVariant.JSX : ts_morph_1.ts.LanguageVariant.Standard;
const semanticSyntaxBySource = new WeakMap();
const collectSemanticSyntax = (source) => {
    const regexSpans = [];
    const statementEnds = new Set();
    const visit = (node) => {
        if (ts_morph_1.ts.isRegularExpressionLiteral(node)) {
            regexSpans.push([node.getStart(source), node.end]);
        }
        if (ts_morph_1.ts.isStatement(node)) {
            statementEnds.add(node.end);
        }
        node.forEachChild(visit);
    };
    visit(source);
    return {
        regexSpans: regexSpans.sort((left, right) => left[0] - right[0]),
        statementEnds: [...statementEnds].sort((left, right) => left - right),
    };
};
/** Print an AST node deterministically using the TypeScript printer. */
const printNode = (node, sourceFile) => {
    const printed = ts_morph_1.ts.createPrinter().printNode(ts_morph_1.ts.EmitHint.Unspecified, node, sourceFile ?? node.getSourceFile());
    return typeof printed === "string" ? printed : "";
};
exports.printNode = printNode;
/** Collect AST-classified regex spans and ASI statement boundaries for a source string or file. */
const semanticSyntax = (input, variant = ts_morph_1.ts.LanguageVariant.Standard) => {
    if (typeof input !== "string") {
        const cached = semanticSyntaxBySource.get(input);
        if (cached !== undefined)
            return cached;
        const computed = collectSemanticSyntax(input);
        semanticSyntaxBySource.set(input, computed);
        return computed;
    }
    const jsx = isJsxVariant(variant);
    const source = ts_morph_1.ts.createSourceFile(jsx ? "input.tsx" : "input.ts", input, ts_morph_1.ts.ScriptTarget.Latest, false, jsx ? ts_morph_1.ts.ScriptKind.TSX : ts_morph_1.ts.ScriptKind.TS);
    return collectSemanticSyntax(source);
};
exports.semanticSyntax = semanticSyntax;
/** Compute a trivia-insensitive token fingerprint preserving regexes, templates, JSX, and ASI boundaries. */
const semanticFingerprint = (text, variant = ts_morph_1.ts.LanguageVariant.Standard, syntax = (0, exports.semanticSyntax)(text, variant)) => {
    const scan = ts_morph_1.ts.createScanner(ts_morph_1.ts.ScriptTarget.Latest, true, toLanguageVariant(variant), text);
    const tokens = [];
    const boundaries = new Set(syntax?.statementEnds ?? []);
    const templateBraceDepths = [];
    let previous = ts_morph_1.ts.SyntaxKind.SemicolonToken;
    let regexIndex = 0;
    for (let kind = scan.scan(); kind !== ts_morph_1.ts.SyntaxKind.EndOfFileToken; kind = scan.scan()) {
        const tokenStart = scan.getTokenStart();
        if (syntax !== null) {
            while (regexIndex < syntax.regexSpans.length && syntax.regexSpans[regexIndex][0] < tokenStart) {
                regexIndex++;
            }
            if (syntax.regexSpans[regexIndex]?.[0] === tokenStart) {
                kind = scan.reScanSlashToken();
                regexIndex++;
            }
        }
        else if ((kind === ts_morph_1.ts.SyntaxKind.SlashToken || kind === ts_morph_1.ts.SyntaxKind.SlashEqualsToken) &&
            regexPreceders.has(previous)) {
            kind = scan.reScanSlashToken();
        }
        if (kind === ts_morph_1.ts.SyntaxKind.CloseBraceToken && templateBraceDepths.length > 0) {
            const depth = templateBraceDepths.length - 1;
            if (templateBraceDepths[depth] === 0) {
                kind = scan.reScanTemplateToken(false);
                if (kind === ts_morph_1.ts.SyntaxKind.LastTemplateToken) {
                    templateBraceDepths.pop();
                }
                else {
                    templateBraceDepths[depth] = 0;
                }
            }
            else {
                templateBraceDepths[depth] = templateBraceDepths[depth] - 1;
            }
        }
        else if (kind === ts_morph_1.ts.SyntaxKind.OpenBraceToken && templateBraceDepths.length > 0) {
            templateBraceDepths[templateBraceDepths.length - 1]++;
        }
        else if (kind === ts_morph_1.ts.SyntaxKind.TemplateHead) {
            templateBraceDepths.push(0);
        }
        if (kind === ts_morph_1.ts.SyntaxKind.TemplateMiddle && templateBraceDepths.length > 0) {
            templateBraceDepths[templateBraceDepths.length - 1] = 0;
        }
        // Rescan zero-width PrivateIdentifier tokens emitted for bare # characters.
        if (kind === ts_morph_1.ts.SyntaxKind.PrivateIdentifier && scan.getTokenStart() === scan.getTokenEnd()) {
            kind = scan.reScanHashToken();
        }
        tokens.push(`${kind}:${scan.getTokenText()}`);
        if (boundaries.has(scan.getTokenEnd())) {
            tokens.push("statement-boundary");
        }
        previous = kind;
    }
    return (0, node_crypto_1.createHash)("sha256").update(tokens.join("\0")).digest("hex");
};
exports.semanticFingerprint = semanticFingerprint;
