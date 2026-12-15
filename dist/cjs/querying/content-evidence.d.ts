import { ts } from "ts-morph";
export interface SemanticSyntax {
    readonly regexSpans: readonly (readonly [number, number])[];
    readonly statementEnds: readonly number[];
}
export type SemanticVariant = boolean | ts.LanguageVariant;
/** Print an AST node deterministically using the TypeScript printer. */
export declare const printNode: (node: ts.Node, sourceFile?: ts.SourceFile) => string;
/** Collect AST-classified regex spans and ASI statement boundaries for a source string or file. */
export declare const semanticSyntax: (input: string | ts.SourceFile, variant?: SemanticVariant) => SemanticSyntax;
/** Compute a trivia-insensitive token fingerprint preserving regexes, templates, JSX, and ASI boundaries. */
export declare const semanticFingerprint: (text: string, variant?: SemanticVariant, syntax?: SemanticSyntax | null) => string;
