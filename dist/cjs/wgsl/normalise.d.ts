import type { ProviderOutput } from "../engine/store";
import type { WgslFacts } from "./facts";
export interface WgslNormaliseOptions {
    readonly weslRoot?: string;
}
export declare const normaliseWgsl: (facts: WgslFacts, universe: readonly string[], _options?: WgslNormaliseOptions) => ProviderOutput;
