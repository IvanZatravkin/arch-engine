/** Purpose: Provide AST-backed semantic syntax scanning and printer helpers. */
import { createHash } from "node:crypto";

import { ts } from "ts-morph";

export interface SemanticSyntax {
  readonly regexSpans: readonly (readonly [number, number])[];
  readonly statementEnds: readonly number[];
}

export type SemanticVariant = boolean | ts.LanguageVariant;

const regexPreceders = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.SemicolonToken,
  ts.SyntaxKind.OpenBraceToken,
  ts.SyntaxKind.OpenParenToken,
  ts.SyntaxKind.OpenBracketToken,
  ts.SyntaxKind.CommaToken,
  ts.SyntaxKind.ColonToken,
  ts.SyntaxKind.FirstAssignment,
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.AsteriskAsteriskToken,
  ts.SyntaxKind.PercentToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.LessThanLessThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  ts.SyntaxKind.AmpersandToken,
  ts.SyntaxKind.BarToken,
  ts.SyntaxKind.CaretToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.EqualsGreaterThanToken,
  ts.SyntaxKind.ReturnKeyword,
  ts.SyntaxKind.ThrowKeyword,
  ts.SyntaxKind.CaseKeyword,
  ts.SyntaxKind.ElseKeyword,
  ts.SyntaxKind.DoKeyword,
  ts.SyntaxKind.InKeyword,
  ts.SyntaxKind.InstanceOfKeyword,
  ts.SyntaxKind.OfKeyword,
  ts.SyntaxKind.DeleteKeyword,
  ts.SyntaxKind.TypeOfKeyword,
  ts.SyntaxKind.VoidKeyword,
  ts.SyntaxKind.AwaitKeyword,
  ts.SyntaxKind.YieldKeyword,
  ts.SyntaxKind.ExclamationToken,
  ts.SyntaxKind.QuestionToken,
]);

const isJsxVariant = (variant: SemanticVariant): boolean =>
  variant === true || variant === ts.LanguageVariant.JSX;

const toLanguageVariant = (variant: SemanticVariant): ts.LanguageVariant =>
  isJsxVariant(variant) ? ts.LanguageVariant.JSX : ts.LanguageVariant.Standard;

const semanticSyntaxBySource = new WeakMap<ts.SourceFile, SemanticSyntax>();

const collectSemanticSyntax = (source: ts.SourceFile): SemanticSyntax => {
  const regexSpans: [number, number][] = [];
  const statementEnds = new Set<number>();
  const visit = (node: ts.Node): void => {
    if (ts.isRegularExpressionLiteral(node)) {
      regexSpans.push([node.getStart(source), node.end]);
    }
    if (ts.isStatement(node)) {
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
export const printNode = (node: ts.Node, sourceFile?: ts.SourceFile): string => {
  const printed: unknown = ts.createPrinter().printNode(
    ts.EmitHint.Unspecified,
    node,
    sourceFile ?? node.getSourceFile(),
  );
  return typeof printed === "string" ? printed : "";
};

/** Collect AST-classified regex spans and ASI statement boundaries for a source string or file. */
export const semanticSyntax = (
  input: string | ts.SourceFile,
  variant: SemanticVariant = ts.LanguageVariant.Standard,
): SemanticSyntax => {
  if (typeof input !== "string") {
    const cached = semanticSyntaxBySource.get(input);
    if (cached !== undefined) return cached;
    const computed = collectSemanticSyntax(input);
    semanticSyntaxBySource.set(input, computed);
    return computed;
  }
  const jsx = isJsxVariant(variant);
  const source = ts.createSourceFile(
    jsx ? "input.tsx" : "input.ts",
    input,
    ts.ScriptTarget.Latest,
    false,
    jsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  return collectSemanticSyntax(source);
};

/** Compute a trivia-insensitive token fingerprint preserving regexes, templates, JSX, and ASI boundaries. */
export const semanticFingerprint = (
  text: string,
  variant: SemanticVariant = ts.LanguageVariant.Standard,
  syntax: SemanticSyntax | null = semanticSyntax(text, variant),
): string => {
  const scan = ts.createScanner(ts.ScriptTarget.Latest, true, toLanguageVariant(variant), text);
  const tokens: string[] = [];
  const boundaries = new Set(syntax?.statementEnds ?? []);
  const templateBraceDepths: number[] = [];
  let previous = ts.SyntaxKind.SemicolonToken;
  let regexIndex = 0;

  for (let kind = scan.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scan.scan()) {
    const tokenStart = scan.getTokenStart();
    if (syntax !== null) {
      while (regexIndex < syntax.regexSpans.length && syntax.regexSpans[regexIndex]![0] < tokenStart) {
        regexIndex++;
      }
      if (syntax.regexSpans[regexIndex]?.[0] === tokenStart) {
        kind = scan.reScanSlashToken();
        regexIndex++;
      }
    } else if (
      (kind === ts.SyntaxKind.SlashToken || kind === ts.SyntaxKind.SlashEqualsToken) &&
      regexPreceders.has(previous)
    ) {
      kind = scan.reScanSlashToken();
    }

    if (kind === ts.SyntaxKind.CloseBraceToken && templateBraceDepths.length > 0) {
      const depth = templateBraceDepths.length - 1;
      if (templateBraceDepths[depth] === 0) {
        kind = scan.reScanTemplateToken(false);
        if (kind === ts.SyntaxKind.LastTemplateToken) {
          templateBraceDepths.pop();
        } else {
          templateBraceDepths[depth] = 0;
        }
      } else {
        templateBraceDepths[depth] = templateBraceDepths[depth]! - 1;
      }
    } else if (kind === ts.SyntaxKind.OpenBraceToken && templateBraceDepths.length > 0) {
      templateBraceDepths[templateBraceDepths.length - 1]!++;
    } else if (kind === ts.SyntaxKind.TemplateHead) {
      templateBraceDepths.push(0);
    }
    if (kind === ts.SyntaxKind.TemplateMiddle && templateBraceDepths.length > 0) {
      templateBraceDepths[templateBraceDepths.length - 1] = 0;
    }

    // Rescan zero-width PrivateIdentifier tokens emitted for bare # characters.
    if (kind === ts.SyntaxKind.PrivateIdentifier && scan.getTokenStart() === scan.getTokenEnd()) {
      kind = scan.reScanHashToken();
    }

    tokens.push(`${kind}:${scan.getTokenText()}`);
    if (boundaries.has(scan.getTokenEnd())) {
      tokens.push("statement-boundary");
    }
    previous = kind;
  }

  return createHash("sha256").update(tokens.join("\0")).digest("hex");
};
