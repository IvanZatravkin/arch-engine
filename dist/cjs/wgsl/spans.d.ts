/** Purpose: Map Naga byte ranges and shader syntax spans to authored WGSL positions. */
import type { WgslIrResult, WgslSyntaxFunction } from "./bridge";
import type { WgslErrorSpanFact, WgslFileFact, WgslPosition } from "./facts";
export declare const positionsFor: (source: string, requested: readonly number[]) => ReadonlyMap<number, WgslPosition>;
export declare const irContractOffsets: (ir: WgslIrResult | undefined) => number[];
export declare const mapErrorSpans: (ir: WgslIrResult, positions: ReadonlyMap<number, WgslPosition>) => WgslErrorSpanFact[];
export declare const mapIrContracts: (ir: WgslIrResult | undefined, positions: ReadonlyMap<number, WgslPosition>, syntaxByName?: ReadonlyMap<string, WgslSyntaxFunction>) => Pick<WgslFileFact, "bindings" | "structs" | "entryPoints">;
