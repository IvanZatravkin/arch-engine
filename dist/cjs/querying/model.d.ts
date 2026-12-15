/** Purpose: Present the fact catalog as a reusable, policy-free codebase model. */
import { ClassCollection, DirectoryCollection, EdgeCollection, FactCollection, ModuleCollection } from "./collections";
import { GraphRelations } from "./relations";
import type { FactCatalog, SourceTreeFacts } from "./index";
export declare class CodebaseModel {
    readonly facts: FactCatalog;
    readonly files: ModuleCollection;
    readonly classes: ClassCollection;
    readonly declarations: FactCollection<SourceTreeFacts["declarations"][number]>;
    readonly moduleEdges: EdgeCollection;
    readonly inheritance: FactCollection<SourceTreeFacts["inheritance"][number]>;
    readonly exports: FactCollection<SourceTreeFacts["exports"][number]>;
    readonly objectMaps: FactCollection<SourceTreeFacts["objectMaps"][number]>;
    readonly directories: DirectoryCollection;
    readonly graph: GraphRelations;
    readonly provenance: FactCatalog["provenance"];
    constructor(facts: FactCatalog);
}
export declare const createCodebaseModel: (catalog: FactCatalog) => CodebaseModel;
