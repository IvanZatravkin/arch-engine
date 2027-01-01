import * as astNs from "typescript7/ast";
import type { QueryContext } from "../index";
import type { ModuleObservationCollection } from "../module-observations";
import type { QuerySession } from "../ts7-session";
import type { Span, SymbolObservation } from "../typescript-evidence";
import type { Fingerprint } from "./content";
import { type Index } from "./declarations";
import type { Answers } from "./semantics";
import { type Site } from "./sites";
export declare function collectRelations(session: QuerySession, index: Index, sites: readonly Site[], answers: Answers, modules: ModuleObservationCollection, fingerprint: Fingerprint, context: QueryContext): {
    symbolSites: SymbolObservation[];
    dynamicBoundaries: {
        readonly span: Span;
        readonly owner?: import("../typescript-evidence").DeclRef;
        readonly label: string;
        readonly workerEntry?: {
            readonly specifier: string;
        } | null;
    }[];
    components: Set<astNs.Node>;
    symbolRelations: import("../source-tree-facts").SymbolRelationFact[];
    dynamic: Map<Site, import("./origins").DynamicKey>;
};
