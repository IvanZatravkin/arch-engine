/** Purpose: Adapt the injected syntax and Naga WASM modules to captured WGSL text. */
import { type WgslIrBinding, type WgslIrEntryPoint, type WgslIrSpan, type WgslIrStruct } from "./ir-contracts";
export type { WgslIrBinding, WgslIrEntryAccess, WgslIrEntryAccessMode, WgslIrEntryIo, WgslIrEntryPoint, WgslIrResourceClass, WgslIrSpan, WgslIrStage, WgslIrStorageAccess, WgslIrStruct, WgslIrStructField } from "./ir-contracts";
export type WgslByteSpan = readonly [start: number, end: number];
export interface WgslSyntaxCall {
    readonly name: string;
    readonly shape: "expression" | "statement";
    readonly nameSpan: WgslByteSpan;
    readonly phrase: WgslByteSpan;
}
export interface WgslSyntaxBinding {
    readonly kind: "parameter" | "local";
    readonly name: string;
    readonly nameSpan: WgslByteSpan;
}
export interface WgslSyntaxFunction {
    readonly name: string;
    readonly stages: readonly string[];
    readonly span: WgslByteSpan;
    readonly calls: readonly WgslSyntaxCall[];
    readonly bindings: readonly WgslSyntaxBinding[];
}
export type WgslSyntaxResult = {
    readonly functions: readonly WgslSyntaxFunction[];
    readonly aliases: readonly string[];
    readonly types: readonly string[];
} | {
    readonly gap: "unsupported-composition";
    readonly family: string;
    readonly count: number;
} | {
    readonly error: string;
};
export interface WgslIrFunction {
    readonly name: string;
    readonly span: {
        readonly start: number;
        readonly end: number;
    };
    readonly stage: "vertex" | "fragment" | "compute" | "other" | null;
    readonly locationDerived: boolean;
    readonly isTrivial: boolean;
    readonly canonicalForm: string;
    readonly canonicalKind: "naga-ir";
    readonly canonicalVersion: "30.0.2";
    readonly canonicalCertainty: "structural (IR)";
    readonly helperEquivalenceVersion?: "naga-30.0.2-v1";
    readonly helperEquivalenceForm?: string;
    readonly helperEquivalenceError?: string;
    readonly calls: readonly WgslIrCall[];
}
export interface WgslIrCall {
    readonly callee: string | null;
    readonly target: string | null;
    readonly callKind: "user" | "builtin" | "constructor" | "unknown";
    readonly span: {
        readonly start: number;
        readonly end: number;
    };
}
export type WgslIrResult = {
    readonly ok: true;
    readonly version: "30.0.2";
    readonly helperEquivalenceVersion?: "naga-30.0.2-v1";
    readonly functions: readonly WgslIrFunction[];
    readonly bindings?: readonly WgslIrBinding[];
    readonly structs?: readonly WgslIrStruct[];
    readonly entryPoints?: readonly WgslIrEntryPoint[];
} | {
    readonly ok: false;
    readonly version: "30.0.2";
    readonly error: string;
    readonly message?: string;
    readonly errorSpans?: readonly {
        readonly start: number;
        readonly end: number;
    }[];
};
export type WgslParserResult = {
    readonly syntax: WgslSyntaxResult;
    readonly ir?: WgslIrResult;
} | {
    readonly syntaxUnavailable: string;
    readonly ir: WgslIrResult;
};
type WeslResult = {
    readonly source: string;
    readonly spans: ReadonlyMap<string, WgslByteSpan>;
    mapLabels(authored: string, labels: readonly WgslIrSpan[]): readonly WgslIrSpan[];
} | Extract<WgslIrResult, {
    ok: false;
}>;
export interface WgslParser {
    compileWesl?(main: string, modules: readonly [string, string][]): WeslResult;
    readonly key: string;
    readonly syntaxAvailable?: boolean;
    parse(source: string): WgslParserResult;
}
/** Both modules receive captured source only; syntax facts and Naga IR remain separate capabilities. */
export declare const createWgslParser: (syntaxWasm: Uint8Array, nagaWasm: Uint8Array, parserKey: string) => WgslParser;
/** Used when the syntax artifact cannot be built; Naga facts never imply authored-call coverage. */
export declare const createNagaOnlyWgslParser: (nagaWasm: Uint8Array, parserKey: string) => WgslParser;
