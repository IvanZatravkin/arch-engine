import { type FactQuery, type QueryContext, type ReviewSourceTree, type SourceDirectoryFact, type SourceModuleAst, type SourceModuleFact, type SourceModuleInput, type SourceTreeFacts } from "./index";
export type SourceModuleKind = "config" | "enforcement" | "example" | "fixture" | "generated" | "production" | "story" | "support" | "test";
export declare const isRuntimeModule: (kind: SourceModuleKind) => boolean;
/** Builds the module fact every source-tree provider emits: the input plus its canonical path, owning layer and AST facts. */
export declare const sourceModuleFact: (context: QueryContext, input: SourceModuleInput, absolutePath: string, ast: SourceModuleAst, extras?: Pick<SourceModuleFact, "isCrateRoot" | "crateRootKind" | "allReachableViaCfgTest" | "submoduleTargets" | "modulePath">) => SourceModuleFact;
/** The import graph needs registered sources but no declaration or export analysis. */
export declare const collectImportTree: (context: QueryContext) => {
    modules: {
        absolutePath: string;
        filePath: string;
        kind: SourceModuleKind;
    }[];
    consumers: readonly import("./source-tree-facts").ConsumerEdgeFact[];
    externalImports: readonly (Omit<import("./source-tree-facts").ConsumerEdgeFact, "target"> & {
        readonly packageName: string;
        readonly unresolved?: true;
    })[];
    inputErrors: readonly {
        readonly detail: string;
        readonly filePath: string;
    }[];
    unresolvedImports: readonly import("./source-tree-facts").UnresolvedImportFact[];
};
/** Derives the directory facts from module facts; shared by every source-tree provider. */
export declare const collectDirectories: (context: QueryContext, modules: readonly SourceModuleFact[]) => readonly SourceDirectoryFact[];
/** Collects canonical module, declaration, edge, and optional review facts from a query context. */
export declare const collectSourceTree: (context: QueryContext) => ReviewSourceTree;
export declare const sourceTreeQuery: FactQuery<SourceTreeFacts>;
export declare const publicModulePaths: (tree: SourceTreeFacts) => Set<string>;
export declare const consumersOf: (tree: SourceTreeFacts, target: string) => string[];
