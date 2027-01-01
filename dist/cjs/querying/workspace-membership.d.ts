import type { SnapshotFileSystem } from "../snapshot";
export interface WorkspaceInputError {
    readonly kind: "parse-error";
    readonly filePath: string;
    readonly detail: string;
}
export interface WorkspaceMembership {
    readonly members: ReadonlyMap<string, string>;
    readonly ambiguous: ReadonlyMap<string, readonly string[]>;
    readonly inputErrors: readonly WorkspaceInputError[];
}
export type WorkspaceGlobMatcher = (pattern: string, filePath: string) => boolean;
/** Resolve captured workspace package membership, surfacing ambiguity and parse limits explicitly. */
export declare const workspaceMembership: (files: SnapshotFileSystem, matchGlob?: WorkspaceGlobMatcher) => WorkspaceMembership;
