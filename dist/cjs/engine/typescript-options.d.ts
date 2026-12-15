/** Purpose: Configure and open the captured TypeScript engine provider. */
import type { Snapshot } from "../snapshot";
import type { EngineExtensionInput } from "./extensions";
import type { Engine, EngineProvider, EngineProviderName } from "./open";
import type { Limit } from "./schema";
export interface TypeScriptProviderOptions {
    readonly tsconfig?: string;
    /** Imports mode collects only the module graph, external packages and import sites. */
    readonly mode?: "review" | "imports";
    /** Set false for import rules that need no member or symbol relations. Defaults to true. */
    readonly includeSymbolRelations?: boolean;
    readonly excludePaths?: readonly string[];
    readonly globs?: readonly string[];
    readonly excludedDirectories?: readonly string[];
    readonly extensions?: readonly EngineExtensionInput[];
}
export type ConfigureTypeScript = (options: TypeScriptProviderOptions) => EngineProvider;
export type OpenTypeScript = (capture: Snapshot, options: TypeScriptProviderOptions) => Engine;
export type ReadLimits = (engine: Engine, provider?: EngineProviderName) => readonly Limit[];
