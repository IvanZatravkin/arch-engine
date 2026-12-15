import { type Project } from "ts-morph";
import type { QueryContext } from "../index";
import type { PackageDeclarationFact, PackageEntryFact } from "./types";
export declare const collectPackageDeclarations: (entries: readonly PackageEntryFact[], context: QueryContext, project: Project, ambiguousExports: readonly {
    readonly filePath: string;
    readonly name: string;
}[]) => PackageDeclarationFact[];
