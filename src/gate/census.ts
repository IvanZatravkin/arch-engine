/** Purpose: Define the census a run produces: one row per rule with its scope funnel, findings and a single flag. */
import type { SnapshotIdentity } from "../snapshot";
import type { Limit, Location, QueryJson, StepCount } from "../engine";

import type { BaselineEntry } from "./baseline";
import type { Coverage } from "./coverage";

/**
 * One state per rule, the first that applies. Zero candidates (`empty-scope`, `below-min-population`) is vacuous; zero
 * findings over candidates is `ok`.
 */
type AnchorFailure = "anchor-incomplete" | "anchor-missing" | "anchor-ambiguous";

export interface AnchorRow {
  readonly name: string;
  readonly state: "resolved" | AnchorFailure;
  readonly count: number;
  readonly location?: Location;
  readonly limits: readonly Limit[];
}

export type Flag =
  | AnchorFailure
  | "unregistered" | "undeclared" | "incomplete" | "empty-scope" | "empty-target" | "below-min-population"
  | "outside-scope" | "new-findings" | "stale" | "fully-baselined" | "report-only" | "ok";

export const FLAGS: readonly Flag[] = [
  "unregistered", "undeclared", "anchor-incomplete", "anchor-missing", "anchor-ambiguous", "incomplete", "empty-scope", "empty-target", "below-min-population",
  "outside-scope", "new-findings", "stale", "fully-baselined", "report-only", "ok",
];

export interface RuleRow {
  readonly id: string;
  readonly ruleId?: string;
  readonly incomplete: { readonly scope: boolean; readonly target: boolean; readonly evidence: boolean };
  readonly incompleteLimits: { readonly scope: readonly Limit[]; readonly target: readonly Limit[]; readonly evidence: readonly Limit[] };
  /** The canonical scope steps; absent for a rule with none. */
  readonly scope?: QueryJson;
  readonly gating: boolean;
  readonly flag: Flag;
  /** The count after each scope step, with what an emptied step finds without its narrowing. */
  readonly funnel: readonly StepCount[];
  /** Subjects the scope selects; absent when the rule declares no scope. */
  readonly population?: number;
  readonly minPopulation?: number;
  readonly target?: { readonly steps: QueryJson; readonly count: number; readonly funnel: readonly StepCount[] };
  readonly anchors?: readonly AnchorRow[];
  /** Facts the scope or target could not see, so a count of zero would not mean none exist. */
  readonly notCollected: readonly string[];
  readonly findings: {
    readonly new: number;
    readonly accepted: number;
    readonly stale: number;
    readonly outside: number;
    /** Where the first findings outside the declared scope point. */
    readonly outsidePlaces: readonly string[];
  };
}

export interface Census {
  readonly v: 1;
  readonly snapshot: SnapshotIdentity;
  readonly baseline?: {
    readonly file: string;
    readonly entries: number;
    /** Total stale entries before `limitCensus` cuts `stale`. */
    readonly staleCount?: number;
    readonly stale: readonly BaselineEntry[];
  };
  /** Totals over every rule, whatever the limit cut from `rules`. */
  readonly summary: { readonly rules: number; readonly gating: number; readonly unregistered: number };
  readonly rules: readonly RuleRow[];
  readonly coverage: Coverage;
  /** Why the gate fails; empty when it passes. */
  readonly failures: readonly string[];
  readonly truncated?: Readonly<Record<string, number>>;
}
