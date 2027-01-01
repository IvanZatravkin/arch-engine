import type { QueryContext } from "./index";
import type { collectReviewTree } from "./review-evidence";
import type { ClassFact, ExportFact, InheritanceFact, SourceDeclarationFact, SourceModuleFact } from "./source-tree-facts";
import type { QuerySession } from "./ts7-session";
type Review = ReturnType<typeof collectReviewTree>;
export declare const projectReviewTree: (context: QueryContext, session: QuerySession, inputs: readonly SourceModuleFact[], review: Review) => {
    symbolRelations?: import("./source-tree-facts").SymbolRelationFact[] | undefined;
    callLiterals?: import("./source-tree-facts").CallLiteralFact[] | undefined;
    modules: {
        ast: {
            declarations: SourceDeclarationFact[];
            exportedDeclarations: SourceDeclarationFact[];
            passThrough: boolean;
        };
        absolutePath: string;
        layer: string | undefined;
        layerRoot: string | undefined;
        layerRootPath: string | undefined;
        isCrateRoot?: boolean;
        crateRootKind?: import("./source-tree-facts").RustCrateRootKind;
        allReachableViaCfgTest?: boolean;
        submoduleTargets?: Readonly<Record<string, string>>;
        modulePath?: string;
        filePath: string;
        kind: import("./source-tree").SourceModuleKind;
    }[];
    declarations: SourceDeclarationFact[];
    classes: ClassFact[];
    inheritance: InheritanceFact[];
    exports: ExportFact[];
    objectMaps: import("./source-tree-facts").ObjectMapFact[];
};
export {};
