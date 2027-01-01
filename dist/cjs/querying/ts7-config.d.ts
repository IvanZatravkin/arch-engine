import { type API, type RawCompilerOptions } from "typescript7/sync";
import type { Ts7HostInput } from "./ts7-host";
export declare const capturedCompilerOptions: (api: API, input: Ts7HostInput, bytes: ReadonlyMap<string, string>) => {
    options: RawCompilerOptions;
    baseUrl: string | undefined;
    diagnostics: string[];
    error: string | undefined;
    configuredFiles: readonly string[];
};
/** A package's source mapping belongs to its own config. Conditions and module mode belong to the caller. */
export declare const memberOptions: (api: API, bytes: ReadonlyMap<string, string>, directory: string, caller: RawCompilerOptions) => RawCompilerOptions | undefined;
