import type { SourceModuleKind } from "../querying/source-tree";
import { type RustParser } from "../rust";
import { type EngineProvider, type ProviderOptions } from "./provider";
export interface RustModuleKindRule {
    readonly glob: string;
    readonly kind: SourceModuleKind;
}
export interface RustProviderOptions extends ProviderOptions {
    readonly parser: RustParser;
    readonly parserKey?: string;
    readonly moduleKinds?: readonly RustModuleKindRule[];
    readonly rawProdLineCount?: boolean;
    readonly inlineUsePaths?: boolean;
    readonly attributeAnchoredSpans?: boolean;
}
/** Rust records per-file module errors as limits and keeps collecting the rest of the snapshot. */
export declare const rust: (options: RustProviderOptions) => EngineProvider;
