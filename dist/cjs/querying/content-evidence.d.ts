/** Purpose: Provide AST-backed semantic syntax scanning and printer helpers. */
import * as ast from "typescript7/ast";
import { type SemanticSyntax } from "./ts7-evidence/content";
import { type QuerySession } from "./ts7-session";
export type { SemanticSyntax };
export type SemanticVariant = boolean | ast.LanguageVariant;
/** Only the session that owns a node can submit it to its native printer. */
export declare const printNode: (session: QuerySession, node: ast.Node) => string;
/** Collect AST-classified literal spans and ASI boundaries for a source string or file. */
export declare const semanticSyntax: (input: string | ast.SourceFile, variant?: SemanticVariant) => SemanticSyntax;
/** A null syntax argument requests the lexical fallback without starting a parser. */
export declare const semanticFingerprint: (text: string, variant?: SemanticVariant, syntax?: SemanticSyntax | null) => string;
