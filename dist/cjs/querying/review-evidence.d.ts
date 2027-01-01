/** Purpose: Compose serializable TypeScript review and source-tree facts from one captured program. */
import type { QueryContext, SourceModuleFact } from "./index";
import { type QuerySession } from "./ts7-session";
import type { TypeScriptEvidence } from "./typescript-evidence";
export declare const collectSessionDeclarations: (session: QuerySession, files: readonly string[]) => (node: unknown) => import("./typescript-evidence").DeclRef | undefined;
export declare function collectReviewTree(context: QueryContext, modules: readonly SourceModuleFact[]): {
    typescriptEvidence: TypeScriptEvidence;
    symbolRelations: import("./source-tree-facts").SymbolRelationFact[];
    index: import("./ts7-evidence/declarations").Index;
    sites: import("./ts7-evidence/sites").Site[];
    answers: import("./ts7-evidence/semantics").Answers;
    dynamic: Map<import("./ts7-evidence/sites").Site, import("./ts7-evidence/origins").DynamicKey>;
    nodes: readonly import("typescript7/ast", { with: { "resolution-mode": "import" } }).Node[];
    declarationAt: (node: unknown) => import("./typescript-evidence").DeclRef | undefined;
    observations: readonly import("./typescript-evidence").ModuleObservation[];
    consumers: readonly import("./source-tree-facts").ConsumerEdgeFact[];
    externalImports: NonNullable<import("./source-tree-facts").SourceTreeFacts["externalImports"]>;
    inputErrors: NonNullable<import("./source-tree-facts").SourceTreeFacts["inputErrors"]>;
    unresolvedImports: readonly import("./source-tree-facts").UnresolvedImportFact[];
    shadowedRequires: ReadonlySet<string>;
};
