import { type LanguageVariant, type Node, type SourceFile } from "typescript7/ast";
import type { Index } from "./declarations";
export interface SemanticSyntax {
    readonly regexSpans: readonly (readonly [number, number])[];
    readonly statementEnds: readonly number[];
    readonly jsxTextSpans?: readonly (readonly [number, number])[];
}
export declare function sourceSyntax(source: SourceFile): SemanticSyntax;
export declare function scanContent(text: string, variant: LanguageVariant, syntax: SemanticSyntax | null): (start: number, end: number, statement: boolean) => string;
export type Fingerprint = (node: Node) => string;
export declare function contentIndex(index: Index): Fingerprint;
