/** Purpose: Resolve one authored crate-relative path per file module, or identify paths made ambiguous by mounts. */
export interface ModulePathNode {
    readonly key: string;
    readonly isCrateRoot: boolean;
    readonly recovered: boolean;
}
export interface ModulePathEdge {
    readonly from: string;
    readonly to: string;
    readonly suffix: string;
}
export interface ModulePathResult {
    readonly paths: ReadonlyMap<string, string>;
    readonly uncertain: ReadonlyMap<string, string>;
}
/** A node can move only unseen -> unique -> ambiguous, so even cyclic module edges terminate. */
export declare const resolveModulePaths: (nodes: readonly ModulePathNode[], edges: readonly ModulePathEdge[]) => ModulePathResult;
