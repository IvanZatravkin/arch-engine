import type { EngineProvider } from "../engine/open";
import type { WgslParser } from "./bridge";
import type { WgslComposeRule } from "./compose";
export interface WgslProviderOptions {
    readonly parser: WgslParser;
    readonly parserKey?: string;
    readonly globs?: readonly string[];
    readonly excludedDirectories?: readonly string[];
    readonly weslRoot?: string;
    readonly compose?: readonly WgslComposeRule[];
}
export type { WgslComposeRule, WgslPreambleSource } from "./compose";
/** WGSL provider over the snapshot's complete configured source universe. */
export declare const wgsl: (options: WgslProviderOptions) => EngineProvider;
