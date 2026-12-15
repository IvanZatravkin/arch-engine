/** Purpose: Collect WGSL syntax facts and separately labelled Naga structural facts from captured text. */
import { type FactQuery } from "../querying";
import type { WgslByteSpan, WgslIrCall, WgslIrFunction, WgslParser, WgslSyntaxBinding } from "./bridge";
import type { WgslIrBinding, WgslIrEntryPoint, WgslIrSpan, WgslIrStruct } from "./ir-contracts";
import { type WgslImportFact, type WgslWeslLimit } from "./wesl";
import { type WgslComposeRule } from "./compose";
export { createWeslResolver } from "./wesl";
export type { WeslContextResolver, WgslImportFact, WgslImportResolution, WgslWeslLimit } from "./wesl";
export interface WgslPosition {
    readonly line: number;
    readonly column: number;
}
export interface WgslCallFact {
    readonly name: string;
    readonly shape: "expression" | "statement";
    readonly nameSpanValid: boolean;
    readonly nameSpan: WgslByteSpan;
    readonly phrase: WgslByteSpan;
    readonly start?: WgslPosition;
    readonly end?: WgslPosition;
}
export interface WgslFunctionFact {
    readonly name: string;
    readonly stage?: "vertex" | "fragment" | "compute";
    readonly stageConflict: boolean;
    readonly bindings: readonly WgslSyntaxBinding[];
    readonly filePath: string;
    readonly span: WgslByteSpan;
    readonly start?: WgslPosition;
    readonly end?: WgslPosition;
    readonly calls: readonly WgslCallFact[];
    readonly irCalls?: readonly WgslIrCall[];
    readonly isTrivial?: boolean;
    readonly canonicalForm?: string;
    readonly helperEquivalenceVersion?: "naga-30.0.2-v1";
    readonly helperEquivalenceForm?: string;
    readonly helperEquivalenceError?: string;
}
export interface WgslIrBindingFact extends WgslIrBinding {
    readonly start?: WgslPosition;
    readonly end?: WgslPosition;
}
export interface WgslIrStructFact extends WgslIrStruct {
    readonly start?: WgslPosition;
    readonly end?: WgslPosition;
}
export interface WgslIrEntryPointFact extends WgslIrEntryPoint {
    readonly start?: WgslPosition;
    readonly end?: WgslPosition;
}
export interface WgslErrorSpanFact {
    readonly span: WgslIrSpan;
    readonly start?: WgslPosition;
    readonly end?: WgslPosition;
}
export interface WgslFileFact {
    readonly filePath: string;
    readonly functions: readonly WgslFunctionFact[];
    readonly types: readonly string[];
    readonly bindings?: readonly WgslIrBindingFact[];
    readonly structs?: readonly WgslIrStructFact[];
    readonly entryPoints?: readonly WgslIrEntryPointFact[];
    readonly imports?: readonly WgslImportFact[];
    readonly weslLimits?: readonly WgslWeslLimit[];
    readonly error?: string;
    readonly unavailable?: string;
    readonly gap?: {
        readonly family: string;
        readonly count: number;
    };
    readonly irError?: string;
    readonly irMessage?: string;
    readonly helperEquivalenceVersion?: "naga-30.0.2-v1";
    readonly irErrorSpans?: readonly WgslErrorSpanFact[];
    readonly irOnly?: {
        readonly unavailable: string;
        readonly weslCompiled?: boolean;
        readonly functions: readonly (WgslIrFunction & {
            readonly start?: WgslPosition;
            readonly end?: WgslPosition;
        })[];
        readonly bindings?: readonly WgslIrBindingFact[];
        readonly structs?: readonly WgslIrStructFact[];
        readonly entryPoints?: readonly WgslIrEntryPointFact[];
        readonly error?: string;
        readonly message?: string;
        readonly errorSpans?: readonly WgslErrorSpanFact[];
    };
}
export interface WgslFacts {
    readonly files: readonly WgslFileFact[];
    readonly syntaxCollected: boolean;
}
export declare const wgslFactsKey: import("../querying").FactKey<WgslFacts>;
export declare const createWgslFactsQuery: (parser: WgslParser, weslRoot?: string, compose?: readonly WgslComposeRule[]) => FactQuery<WgslFacts>;
