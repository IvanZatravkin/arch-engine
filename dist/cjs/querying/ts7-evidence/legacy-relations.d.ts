import type { Node } from "typescript7/ast";
import type { QueryContext } from "../index";
import type { SymbolRelationFact } from "../source-tree-facts";
import type { QuerySession } from "../ts7-session";
import type { Span } from "../typescript-evidence";
import { type Index } from "./declarations";
import type { Site } from "./sites";
export declare function legacyRelations(session: QuerySession, index: Index, context: QueryContext): {
    relations: SymbolRelationFact[];
    add(site: Site, span: Span, target: Node | undefined): void;
};
