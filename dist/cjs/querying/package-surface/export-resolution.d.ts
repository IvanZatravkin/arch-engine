import type { SourceFile } from "typescript7/ast";
import type { PackageBindings } from "./bindings";
export declare const inspectExportSurface: (entry: SourceFile, bindings: PackageBindings) => {
    readonly ambiguous: readonly {
        readonly filePath: string;
        readonly name: string;
    }[];
    readonly files: readonly string[];
    readonly issues: readonly string[];
};
