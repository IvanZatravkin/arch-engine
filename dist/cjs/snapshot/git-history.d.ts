export interface GitHistoryCapture {
    readonly base: string;
    readonly head: string;
    /** Repository-relative snapshot directory, including the trailing slash when nonempty. */
    readonly pathPrefix?: string;
    readonly commits: readonly {
        readonly id: string;
        readonly parent: string;
        readonly nameStatus: string;
        readonly numstat: string;
    }[];
}
interface FileChange {
    readonly path: string;
    readonly previousPath?: string;
    readonly status: "added" | "deleted" | "modified" | "renamed";
}
export declare const parseNameStatus: (text: string) => FileChange[];
export declare const changeKey: (change: Pick<FileChange, "path" | "previousPath">) => string;
export declare const parseNumstat: (text: string) => Map<string, {
    readonly added: number | null;
    readonly deleted: number | null;
}>;
export declare const captureGitHistory: (repository: string, baseRevision: string, headRevision: string) => GitHistoryCapture;
export {};
