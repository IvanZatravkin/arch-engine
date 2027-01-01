import { type API, type ModuleResolver, type RawCompilerOptions, type ResolutionMode, type ResolvedModule, type Snapshot } from "typescript7/sync";
import type { SnapshotFileSystem } from "../snapshot";
import type { ModuleTarget } from "./typescript-evidence";
export interface Lookup {
    readonly resolved?: ResolvedModule;
    readonly target?: ModuleTarget;
}
export declare const workspaceLookup: (api: API, snapshot: Snapshot, files: SnapshotFileSystem, bytes: ReadonlyMap<string, string>, options: RawCompilerOptions, createResolver: (options: RawCompilerOptions) => ModuleResolver) => (name: string, importer: string, mode: ResolutionMode | undefined) => Lookup | undefined;
