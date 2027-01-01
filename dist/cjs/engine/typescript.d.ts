import { type QuerySession } from "../querying";
import type { SnapshotFileSystem } from "../snapshot/filesystem";
import { type EngineProvider } from "./provider";
import type { TypeScriptProviderOptions } from "./typescript-options";
export type TypeScriptScopeOptions = Omit<TypeScriptProviderOptions, "mode"> & {
    readonly mode?: "review";
    readonly extraRoots?: readonly string[];
};
export interface TypeScriptScope {
    readonly provider: EngineProvider;
    readonly query: () => QuerySession;
}
declare const assertScope: unique symbol;
type BoundProvider = EngineProvider & {
    readonly [assertScope]?: (files: SnapshotFileSystem) => void;
};
/** A cache hit skips collect(), so the input check must run before the cache lookup. */
export declare const validateScope: (provider: BoundProvider, files: SnapshotFileSystem) => void;
export declare const isScoped: (provider: BoundProvider) => boolean;
export declare const typescript: (options: TypeScriptProviderOptions) => EngineProvider;
export declare const withTypeScriptScope: <T>(files: SnapshotFileSystem, options: TypeScriptScopeOptions, run: (scope: TypeScriptScope) => T) => T;
export {};
