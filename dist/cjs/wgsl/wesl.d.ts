import type { QueryContext } from "../querying";
export type WgslImportResolution = "local" | "unresolved" | "uncaptured" | "unparsed";
export interface WgslImportFact {
    readonly filePath: string;
    readonly line: number;
    readonly column: number;
    readonly endLine: number;
    readonly endColumn: number;
    readonly statementLine: number;
    readonly statementColumn: number;
    readonly specifier: string;
    readonly targetPath: string;
    readonly resolution: WgslImportResolution;
    readonly targetFile?: string;
    readonly detail?: string;
}
export interface WgslWeslLimit {
    readonly filePath: string;
    readonly line?: number;
    readonly column?: number;
    readonly targetFile?: string;
    readonly kind: "not-collected" | "unresolved-import" | "uncaptured" | "parse-error";
    readonly families: readonly ("imports" | "site:import")[];
    readonly detail: string;
}
export interface WgslWeslFileResult {
    readonly root?: string;
    readonly imports: readonly WgslImportFact[];
    readonly limits: readonly WgslWeslLimit[];
}
export type WeslContextResolver = (filePath: string, source: string) => WgslWeslFileResult;
export declare const createWeslResolver: (context: QueryContext, explicitRoot?: string) => WeslContextResolver;
export declare const createWeslContext: (context: QueryContext, explicitRoot?: string) => {
    resolve: WeslContextResolver;
    shaderPaths: Map<string, string>;
};
