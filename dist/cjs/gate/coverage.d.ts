import type { Graph, Touched } from "../engine";
export type CoverageKind = "callEdges" | "declarations" | "importEdges" | "modules";
/** `reportOnlyOnly` are covered nodes that no gating rule looks at. */
export interface Tally {
    readonly total: number;
    readonly covered: number;
    readonly reportOnlyOnly: number;
}
export type Tallies = Readonly<Record<CoverageKind, Tally>>;
export interface Coverage {
    readonly kinds: Tallies;
    readonly byRule: readonly {
        readonly selector: string;
        readonly subjects: Tallies;
        readonly evidence: Tallies;
        readonly subjectKeys: Readonly<Record<CoverageKind, readonly string[]>>;
        readonly evidenceKeys: Readonly<Record<CoverageKind, readonly string[]>>;
    }[];
    /** Every folder with the nodes under it, the fullest gaps first. */
    readonly folders: readonly ({
        readonly folder: string;
    } & Tallies)[];
    /** The largest folders in which no rule touches any node. */
    readonly uncovered: readonly {
        readonly folder: string;
        readonly nodes: number;
    }[];
}
/** What one rule looked at: its subject scope plus the queries it ran for evidence. */
export interface Contribution {
    readonly selector: string;
    readonly gating: boolean;
    readonly subjects: Touched;
    readonly evidence: readonly Touched[];
}
export declare const measureCoverage: (graph: Graph, contributions: readonly Contribution[]) => Coverage;
