import type { QueryContext } from "../index";
import type { PackageBindings } from "./bindings";
import type { PackageDeclarationFact, PackageEntryFact } from "./types";
export declare const collectPackageDeclarations: (entries: readonly PackageEntryFact[], context: QueryContext, bindings: PackageBindings, ambiguousExports: readonly {
    readonly filePath: string;
    readonly name: string;
}[]) => PackageDeclarationFact[];
