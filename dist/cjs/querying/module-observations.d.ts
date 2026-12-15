import { Node, type SourceFile } from "ts-morph";
import { type ConsumerEdgeFact, type QueryContext, type SourceModuleFact, type SourceTreeFacts, type UnresolvedImportFact } from "./index";
import type { DeclRef, ModuleObservation } from "./typescript-evidence";
export interface ModuleObservationCollection {
    readonly observations: readonly ModuleObservation[];
    readonly consumers: readonly ConsumerEdgeFact[];
    readonly externalImports: NonNullable<SourceTreeFacts["externalImports"]>;
    readonly inputErrors: NonNullable<SourceTreeFacts["inputErrors"]>;
    readonly unresolvedImports: readonly UnresolvedImportFact[];
    readonly shadowedRequires: ReadonlySet<string>;
}
export declare const collectModuleObservations: (context: QueryContext, modules: readonly Pick<SourceModuleFact, "absolutePath" | "filePath">[], sourceFiles: ReadonlyMap<string, SourceFile>, ownerAt?: (node: Node) => DeclRef | undefined) => ModuleObservationCollection;
