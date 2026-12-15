/** Purpose: Build the shared declaration attributes for paired and Naga-only WGSL IR facts. */
import type { Attrs } from "../engine/schema";
interface IrDeclarationAttributes {
    readonly canonicalCertainty?: string;
    readonly canonicalForm?: string;
    readonly canonicalKind?: string;
    readonly canonicalVersion?: string;
    readonly helperEquivalenceVersion?: "naga-30.0.2-v1";
    readonly helperEquivalenceForm?: string;
    readonly helperEquivalenceError?: string;
    readonly isTrivial?: boolean;
    readonly stage?: string | null;
}
export declare const wgslIrDeclarationAttrs: (fact: IrDeclarationAttributes) => Attrs | undefined;
export declare const helperEquivalenceProblem: (fact: {
    readonly name: string;
    readonly helperEquivalenceVersion?: string;
    readonly helperEquivalenceError?: string;
    readonly helperEquivalenceForm?: string;
}, fileVersion?: string) => string | undefined;
export {};
