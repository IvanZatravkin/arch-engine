/** Purpose: Collect ordinary and imports-only edges without invoking the review projector. */
import type { SourceFile } from "typescript7/ast";
import type { QueryContext } from "./index";
import type { ConsumerEdgeFact, SourceModuleFact, SourceTreeFacts, UnresolvedImportFact } from "./source-tree-facts";
import type { ModuleObservation } from "./typescript-evidence";
export interface ModuleObservationCollection {
    readonly observations: readonly ModuleObservation[];
    readonly consumers: readonly ConsumerEdgeFact[];
    readonly externalImports: NonNullable<SourceTreeFacts["externalImports"]>;
    readonly inputErrors: NonNullable<SourceTreeFacts["inputErrors"]>;
    readonly unresolvedImports: readonly UnresolvedImportFact[];
    readonly shadowedRequires: ReadonlySet<string>;
}
export declare function collectModuleObservations(context: QueryContext, modules: readonly Pick<SourceModuleFact, "absolutePath" | "filePath">[], sourceFiles: ReadonlyMap<string, SourceFile>): ModuleObservationCollection;
