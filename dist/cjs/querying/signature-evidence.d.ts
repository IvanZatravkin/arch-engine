/** Purpose: Render compiler and declared signature evidence with recoverable fallbacks. */
import { ts } from "ts-morph";
import type { Span } from "./typescript-evidence";
export interface SignatureEvidence {
    readonly location: Span;
    readonly basis: "declared" | "compiler";
    readonly status: "available" | "unavailable";
    readonly detail?: string;
    readonly declaredSource?: string;
}
export interface RenderedSignature {
    readonly signature: string;
    readonly evidence: SignatureEvidence;
}
export interface CollectedSignatureEvidence {
    readonly signature: string | null;
    readonly signatureEvidence: SignatureEvidence;
}
export interface SignatureEvidenceOptions {
    readonly file?: string;
    readonly print?: (node: ts.Node, sourceFile?: ts.SourceFile) => unknown;
}
/** Render one compiler signature, retaining its source declaration when the compiler cannot render it. */
export declare const renderSignature: (node: ts.SignatureDeclaration, checker: ts.TypeChecker, file: string, print?: (target: ts.Node, sourceFile?: ts.SourceFile) => unknown) => RenderedSignature;
/**
 * Record source-authored declaration text; classes keep only their public members. Without a checker the text is
 * body-free source; with one, public members carry their inferred types.
 */
export declare const declaredSignature: (node: ts.Node, file: string, checker?: ts.TypeChecker) => RenderedSignature;
/** Collect nullable export-safe signature and evidence while preserving declared source on unavailable. */
export declare const collectSignatureEvidence: (node: ts.Node, checker: ts.TypeChecker, fileOrOptions?: string | SignatureEvidenceOptions) => CollectedSignatureEvidence;
