/** Purpose: Project ordinary TypeScript facts without collecting review sites or rendering signatures. */
import * as ast from "typescript7/ast";
import type { QueryContext } from "./index";
import type { ClassFact, ExportFact, InheritanceFact, SourceModuleFact, SymbolDeclarationRef } from "./source-tree-facts";
import { type QuerySession } from "./ts7-session";
export declare function collectOrdinaryTree(context: QueryContext, session: QuerySession, inputs: readonly SourceModuleFact[]): {
    modules: {
        ast: import("./source-tree-facts").SourceModuleAst;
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
    classes: ClassFact[];
    exports: ExportFact[];
    sourceFiles: Map<string, ast.SourceFile>;
    relationOwners: Map<ast.Node, SymbolDeclarationRef> | undefined;
    inheritance: InheritanceFact[];
    objectMaps: import("./source-tree-facts").ObjectMapFact[];
};
