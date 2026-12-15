import type { SnapshotFileSystem } from "../snapshot";
import type { WgslParser, WgslParserResult } from "./bridge";
export type WgslPreambleSource = string | {
    readonly file: string;
    readonly rustConst?: string;
} | {
    readonly text: string;
};
export interface WgslComposeRule {
    /** Root-relative globs matched in rule order. */
    readonly shaders: readonly string[];
    /** Ordered required preamble pieces. */
    readonly preamble: readonly WgslPreambleSource[];
    /** Ordered preamble alternatives tried after the required preamble fails. */
    readonly fallbackPreambles?: readonly (readonly WgslPreambleSource[])[];
    /** Optional same-directory filenames, tried after preamble candidates. */
    readonly siblingFallback?: readonly string[];
}
type CompositionResult = WgslParserResult | {
    readonly compositionUnavailable: string;
};
/** Applies the first matching data-only composition rule using only captured text. */
export declare const composeWgslFile: (files: SnapshotFileSystem, parser: WgslParser, rules: readonly WgslComposeRule[], file: string, source: string) => CompositionResult;
/** The compiler resolves item imports and inline paths. Import sites alone cannot identify the dependencies. */
export declare const composeWeslFile: (files: SnapshotFileSystem, parser: WgslParser, rules: readonly WgslComposeRule[], file: string, source: string, root: string | undefined, shaderPaths: ReadonlyMap<string, string>) => CompositionResult;
export {};
