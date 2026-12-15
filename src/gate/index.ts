/** Purpose: Expose the rule gate: scoped rules, one runner that owns the gate's composition, the shared baseline and the census. */
export { matchBaseline } from "./baseline";
export type { BaselineEntry, BaselineMatch } from "./baseline";
export { FLAGS } from "./census";
export type { AnchorRow, Census, Flag, RuleRow } from "./census";
export type { Contribution, Coverage, CoverageKind, Tally, Tallies } from "./coverage";
export { formatCensus, limitCensus } from "./format";
export { isScoped } from "./rule";
export type { GateRule, LegacyRule, QueryView, ScopedRule } from "./rule";
export { runGate } from "./run";
export type { GateConfig } from "./run";
