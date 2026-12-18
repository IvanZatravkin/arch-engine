import type { CargoLimitEntry } from "./cargo-lints";
import { type Manifest } from "./cargo-manifest";
export interface CargoCrateGroup {
    readonly root: Manifest | undefined;
    readonly members: readonly Manifest[];
}
/** Workspace membership is local to each root; unclaimed package manifests are standalone crates. */
export declare const discoverCargoCrateGroups: (workspaceRoots: readonly Manifest[], manifests: ReadonlyMap<string, Manifest>, manifestPaths: ReadonlySet<string>, limits: CargoLimitEntry[]) => readonly CargoCrateGroup[];
