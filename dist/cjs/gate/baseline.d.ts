/** Purpose: Match findings against accepted debt: what is new, what is accepted and which entries no longer match anything. */
import type { ArchitectureFinding } from "../core";
/** One accepted finding, matched by rule, path and WHAT text; `count` accepts that many identical findings. */
export interface BaselineEntry {
    readonly rule: string;
    readonly path: string;
    readonly what: string;
    readonly count?: number;
}
export interface BaselineMatch {
    readonly fresh: readonly ArchitectureFinding[];
    readonly accepted: readonly ArchitectureFinding[];
    /** Input positions accepted, preserving duplicate occurrences of the same object. */
    readonly acceptedIndexes: readonly number[];
    /** Entries, or the part of an entry's count, that matched no finding. */
    readonly stale: readonly BaselineEntry[];
}
export declare const matchBaseline: (findings: readonly ArchitectureFinding[], entries: readonly BaselineEntry[]) => BaselineMatch;
