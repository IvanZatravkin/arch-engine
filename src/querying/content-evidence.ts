/** Purpose: Provide AST-backed semantic syntax scanning and printer helpers. */
import * as ast from "typescript7/ast";

import { scanContent, sourceSyntax, type SemanticSyntax } from "./ts7-evidence/content";
import { hostForSession, type QuerySession } from "./ts7-session";
import { withSyntaxSource } from "./ts7-session-syntax";

export type { SemanticSyntax };
export type SemanticVariant = boolean | ast.LanguageVariant;

const languageVariant = (variant: SemanticVariant): ast.LanguageVariant =>
  variant === true || variant === ast.LanguageVariant.JSX ? ast.LanguageVariant.JSX : ast.LanguageVariant.Standard;

/** Only the session that owns a node can submit it to its native printer. */
export const printNode = (session: QuerySession, node: ast.Node): string => {
  session.positionOf(node);
  const { printer } = hostForSession(session).api;
  return ast.isSourceFile(node) ? printer.printFile(node) : printer.printNode(node);
};

/** Collect AST-classified literal spans and ASI boundaries for a source string or file. */
export const semanticSyntax = (
  input: string | ast.SourceFile,
  variant: SemanticVariant = ast.LanguageVariant.Standard,
): SemanticSyntax => {
  if (typeof input !== "string") return sourceSyntax(input);
  const jsx = languageVariant(variant) === ast.LanguageVariant.JSX;
  return withSyntaxSource(input, jsx ? ast.ScriptKind.TSX : ast.ScriptKind.TS, sourceSyntax);
};

/** A null syntax argument requests the lexical fallback without starting a parser. */
export const semanticFingerprint = (
  text: string,
  variant: SemanticVariant = ast.LanguageVariant.Standard,
  syntax: SemanticSyntax | null = semanticSyntax(text, variant),
): string => scanContent(text, languageVariant(variant), syntax)(0, text.length, true);
