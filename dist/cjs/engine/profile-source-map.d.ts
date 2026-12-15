export interface ParsedProfileMap {
    readonly sources: readonly string[];
    readonly names: readonly string[];
    readonly sourceRoot?: string;
    readonly sourcesContent?: readonly (string | null)[];
    readonly lines: readonly (readonly Segment[])[];
}
interface Segment {
    readonly generatedColumn: number;
    readonly source: number;
    readonly line: number;
    readonly column: number;
    readonly name?: number;
}
export declare const parseProfileSourceMap: (text: string) => ParsedProfileMap;
export declare const profileMapLocation: (map: ParsedProfileMap, line0: number, column0: number) => {
    source: string;
    sourceIndex: number;
    line: number;
    column: number;
    name?: string;
} | undefined;
export declare const resolveProfileSource: (raw: string, files: ReadonlySet<string>, sourceRoot?: string) => string | undefined;
export declare const resolveDirectProfileSource: (url: string, files: ReadonlySet<string>, sourceRoot?: string) => string | undefined;
export {};
