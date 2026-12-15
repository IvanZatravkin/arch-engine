import { type SourceFile } from "ts-morph";
export declare const inspectExportSurface: (entry: SourceFile, rootDirectory: string) => {
    readonly ambiguous: readonly {
        readonly filePath: string;
        readonly name: string;
    }[];
    readonly files: readonly string[];
    readonly issues: readonly string[];
};
