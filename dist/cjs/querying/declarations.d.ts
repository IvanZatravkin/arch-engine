/** Purpose: Collect declarations, compiler-resolved class edges, exports, and object maps. */
import { type SourceFile } from "ts-morph";
import type { ClassFact, ExportFact, InheritanceFact, ObjectMapFact, QueryContext, SourceModuleFact } from "./index";
declare const collectClasses: (context: QueryContext, modules: readonly SourceModuleFact[], sourceFiles: ReadonlyMap<string, SourceFile>) => {
    readonly classes: readonly ClassFact[];
    readonly inheritance: readonly InheritanceFact[];
};
declare const collectExports: (context: QueryContext, modules: readonly SourceModuleFact[], sourceFiles: ReadonlyMap<string, SourceFile>) => readonly ExportFact[];
declare const collectObjectMaps: (context: QueryContext, modules: readonly SourceModuleFact[], sourceFiles: ReadonlyMap<string, SourceFile>) => readonly ObjectMapFact[];
export { collectClasses, collectExports, collectObjectMaps };
