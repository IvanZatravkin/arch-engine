/** Purpose: Hash source ranges using token boundaries from the same syntax tree as the checker. */
import { createHash } from "node:crypto";
import * as astNs from "typescript7/ast";
import { SyntaxKind, type LanguageVariant, type Node, type SourceFile } from "typescript7/ast";
import type { Index } from "./declarations";

const { createScanner, isJsxText, isRegularExpressionLiteral, isSourceFile, isStatement } = astNs;

interface Token {
  readonly start: number;
  readonly end: number;
  readonly value: string;
}

export interface SemanticSyntax {
  readonly regexSpans: readonly (readonly [number, number])[];
  readonly statementEnds: readonly number[];
  readonly jsxTextSpans?: readonly (readonly [number, number])[];
}

const regexPreceders = new Set<SyntaxKind>([
  SyntaxKind.SemicolonToken,
  SyntaxKind.OpenBraceToken,
  SyntaxKind.OpenParenToken,
  SyntaxKind.OpenBracketToken,
  SyntaxKind.CommaToken,
  SyntaxKind.ColonToken,
  SyntaxKind.EqualsToken,
  SyntaxKind.PlusToken,
  SyntaxKind.MinusToken,
  SyntaxKind.AsteriskToken,
  SyntaxKind.AsteriskAsteriskToken,
  SyntaxKind.PercentToken,
  SyntaxKind.LessThanToken,
  SyntaxKind.GreaterThanToken,
  SyntaxKind.LessThanEqualsToken,
  SyntaxKind.GreaterThanEqualsToken,
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.LessThanLessThanToken,
  SyntaxKind.GreaterThanGreaterThanToken,
  SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  SyntaxKind.AmpersandToken,
  SyntaxKind.BarToken,
  SyntaxKind.CaretToken,
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.QuestionQuestionToken,
  SyntaxKind.EqualsGreaterThanToken,
  SyntaxKind.ReturnKeyword,
  SyntaxKind.ThrowKeyword,
  SyntaxKind.CaseKeyword,
  SyntaxKind.ElseKeyword,
  SyntaxKind.DoKeyword,
  SyntaxKind.InKeyword,
  SyntaxKind.InstanceOfKeyword,
  SyntaxKind.OfKeyword,
  SyntaxKind.DeleteKeyword,
  SyntaxKind.TypeOfKeyword,
  SyntaxKind.VoidKeyword,
  SyntaxKind.AwaitKeyword,
  SyntaxKind.YieldKeyword,
  SyntaxKind.ExclamationToken,
  SyntaxKind.QuestionToken,
]);

const cache = new WeakMap<SourceFile, SemanticSyntax>();

class Syntax {
  private readonly regexSpans: [number, number][] = [];
  private readonly jsxTextSpans: [number, number][] = [];
  private readonly ends = new Set<number>();

  add(node: Node) {
    if (isRegularExpressionLiteral(node)) this.regexSpans.push([node.getStart(), node.end]);
    // JSX whitespace and comment-like sequences are text, including trivia before getStart().
    if (isJsxText(node)) this.jsxTextSpans.push([node.pos, node.end]);
    if (isStatement(node)) this.ends.add(node.end);
  }

  finish(source: SourceFile): SemanticSyntax {
    const syntax = {
      regexSpans: this.regexSpans.sort(([a], [b]) => a - b),
      statementEnds: [...this.ends].sort((a, b) => a - b),
      ...(this.jsxTextSpans.length ? { jsxTextSpans: this.jsxTextSpans } : {}),
    };
    cache.set(source, syntax);
    return syntax;
  }
}

export function sourceSyntax(source: SourceFile): SemanticSyntax {
  const cached = cache.get(source);
  if (cached) return cached;
  const syntax = new Syntax();
  const visit = (node: Node): void => {
    syntax.add(node);
    node.forEachChild(visit);
  };
  visit(source);
  return syntax.finish(source);
}

export function scanContent(text: string, variant: LanguageVariant, syntax: SemanticSyntax | null) {
  const scanner = createScanner(true, variant, text);
  const tokens: Token[] = [];
  const ends = new Set(syntax?.statementEnds);
  const jsx = new Map(syntax?.jsxTextSpans);
  const braces: boolean[] = [];
  let previous = SyntaxKind.SemicolonToken;
  let regexIndex = 0;
  for (;;) {
    // Consume these spans before scan() can skip comment-like text or a run of spaces.
    const pos = scanner.getTokenEnd();
    const jsxEnd = jsx.get(pos);
    if (jsxEnd !== undefined && jsxEnd > pos && jsxEnd <= text.length) {
      tokens.push({ start: pos, end: jsxEnd, value: `${SyntaxKind.JsxText}:${text.slice(pos, jsxEnd)}` });
      scanner.resetTokenState(jsxEnd);
      continue;
    }
    let kind = scanner.scan();
    if (kind === SyntaxKind.EndOfFile) break;
    const start = scanner.getTokenStart();
    if (syntax) {
      while (regexIndex < syntax.regexSpans.length && syntax.regexSpans[regexIndex]![0] < start) regexIndex++;
      if (syntax.regexSpans[regexIndex]?.[0] === start) kind = scanner.reScanSlashToken();
    } else if ((kind === SyntaxKind.SlashToken || kind === SyntaxKind.SlashEqualsToken) && regexPreceders.has(previous)) {
      kind = scanner.reScanSlashToken();
    }
    if (kind === SyntaxKind.CloseBraceToken && braces.pop()) kind = scanner.reScanTemplateToken(false);
    if (kind === SyntaxKind.OpenBraceToken) braces.push(false);
    if (kind === SyntaxKind.TemplateHead || kind === SyntaxKind.TemplateMiddle) braces.push(true);
    if (kind === SyntaxKind.PrivateIdentifier && scanner.getTokenEnd() === start) kind = scanner.reScanHashToken();
    tokens.push({ start, end: scanner.getTokenEnd(), value: `${kind}:${scanner.getTokenText()}` });
    previous = kind;
  }
  return (start: number, end: number, statement: boolean): string => {
    let low = 0;
    let high = tokens.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (tokens[middle]!.start < start) low = middle + 1;
      else high = middle;
    }
    const values: string[] = [];
    for (let i = low; i < tokens.length && tokens[i]!.end <= end; i++) {
      const token = tokens[i]!;
      values.push(token.value);
      // Keep ASI inside the range. In `return f()` the last token also ends the
      // enclosing return statement, which belongs to the caller, outside the call.
      if ((token.end < end || statement) && ends.has(token.end)) values.push("statement-boundary");
    }
    return createHash("sha256").update(values.join("\0")).digest("hex");
  };
}

export type Fingerprint = (node: Node) => string;

export function contentIndex(index: Index): Fingerprint {
  const syntax = new Map(index.sources.map((source) => [source, new Syntax()]));
  for (const node of index.nodes) syntax.get(node.getSourceFile())!.add(node);
  const files = new Map(index.sources.map((source) => [
    source, scanContent(source.text, source.languageVariant, syntax.get(source)!.finish(source)),
  ]));
  return (node) => {
    const source = node.getSourceFile();
    const start = isSourceFile(node) ? 0 : node.getStart(source);
    return files.get(source)!(start, node.end, isStatement(node) || isSourceFile(node));
  };
}
