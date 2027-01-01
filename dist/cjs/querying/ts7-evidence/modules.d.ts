import type { QueryContext } from "../index";
import type { ModuleObservationCollection } from "../module-observations";
import { type QuerySession } from "../ts7-session";
import type { Fingerprint } from "./content";
import { type Index } from "./declarations";
import type { Answers } from "./semantics";
export { importLiteral } from "../require-binding";
export declare function collectModules(session: QuerySession, context: QueryContext, index: Index, _answers: Answers, fingerprint: Fingerprint): ModuleObservationCollection;
export declare function projectModules(session: QuerySession, context: QueryContext, syntax: Pick<Index, "sources" | "nodes">, review?: {
    readonly index: Index;
    readonly fingerprint: Fingerprint;
}): ModuleObservationCollection;
