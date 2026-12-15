/** Purpose: Define what a gated rule declares: the subjects it judges, a target it expects to exist and how many subjects keep it alive. */
import type { ArchitectureFinding, ArchitectureRule } from "../core";
import type { Engine, Entity, Query } from "../engine";
/** Read-only queries over the rule's snapshot, for evidence beyond its subjects; each one counts toward graph coverage. */
export type QueryView = Pick<Engine, "fromJSON" | "query">;
export interface ScopedRule {
    readonly id: string;
    /** Identity of this selector when multiple selectors share one finding id. */
    readonly selector?: string;
    /** The steps that select the rule's subjects. */
    readonly scope: (open: Query) => Query;
    /** What the rule names and expects to exist, such as a path it forbids; counted like the scope. */
    readonly target?: (open: Query) => Query;
    /** Named prerequisites, each resolved to exactly one entity before the check runs. */
    readonly anchors?: Readonly<Record<string, (open: Query) => Query>>;
    /** With fewer subjects than this the rule is vacuous; a gating rule then fails the gate. */
    readonly minPopulation?: number;
    /** Globs, besides the subjects' own files, where its findings may point, such as a reached target. */
    readonly locations?: readonly string[];
    readonly check: (subjects: readonly Entity[], view: QueryView, anchors: Readonly<Record<string, Entity>>) => readonly ArchitectureFinding[];
}
/** A rule written for `runArchitecture`. It declares no scope, so the census shows it `undeclared`. */
export interface LegacyRule {
    readonly id: string;
    readonly legacy: ArchitectureRule;
}
export type GateRule = LegacyRule | ScopedRule;
export declare const isScoped: (rule: GateRule) => rule is ScopedRule;
