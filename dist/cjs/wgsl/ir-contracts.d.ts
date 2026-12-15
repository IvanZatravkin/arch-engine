/** Purpose: Type contracts, validators, and decoders for WGSL Naga IR bindings, structs, and entry points. */
export interface WgslIrSpan {
    readonly start: number;
    readonly end: number;
}
export type WgslIrResourceClass = "sampled-texture" | "sampler" | "uniform-buffer" | "storage-texture" | "storage-buffer" | "other";
export type WgslIrStorageAccess = "load" | "store" | "load_store" | "atomic";
export type WgslIrEntryAccessMode = "read" | "write" | "read_write";
export type WgslIrStage = "vertex" | "fragment" | "compute" | "other";
export interface WgslIrBinding {
    readonly name: string | null;
    readonly group: number;
    readonly binding: number;
    readonly addressSpace: string;
    readonly storageAccess: WgslIrStorageAccess | null;
    readonly resourceClass: WgslIrResourceClass;
    readonly wgslType: string;
    readonly structName: string | null;
    readonly span: WgslIrSpan;
}
export interface WgslIrStructField {
    readonly name: string;
    readonly wgslType: string;
}
export interface WgslIrStruct {
    readonly name: string;
    readonly span: WgslIrSpan;
    readonly fields: readonly WgslIrStructField[];
}
export interface WgslIrEntryIo {
    readonly name: string | null;
    readonly wgslType: string;
    readonly binding: string | null;
}
export interface WgslIrEntryAccess {
    readonly group: number;
    readonly binding: number;
    readonly name: string | null;
    readonly access: WgslIrEntryAccessMode;
}
export interface WgslIrEntryPoint {
    readonly name: string;
    readonly stage: WgslIrStage;
    readonly span: WgslIrSpan;
    readonly inputs: readonly WgslIrEntryIo[];
    readonly outputs: readonly WgslIrEntryIo[];
    readonly accesses: readonly WgslIrEntryAccess[];
}
export interface WgslIrContracts {
    readonly bindings: readonly WgslIrBinding[];
    readonly structs: readonly WgslIrStruct[];
    readonly entryPoints: readonly WgslIrEntryPoint[];
}
export interface WgslHelperEquivalence {
    readonly version: "naga-30.0.2-v1";
    readonly functions: readonly {
        readonly form?: string;
        readonly error?: string;
    }[];
}
/** Preserve legacy IR when a bridge's optional helper-equivalence capability is absent or malformed. */
export declare const decodeNagaHelperEquivalence: (result: Record<string, unknown>, functions: readonly unknown[]) => WgslHelperEquivalence | undefined;
export declare const decodeNagaContracts: (result: Record<string, unknown>) => WgslIrContracts;
export declare const decodeNagaError: (result: Record<string, unknown>) => {
    readonly message?: string;
    readonly errorSpans?: readonly WgslIrSpan[];
};
