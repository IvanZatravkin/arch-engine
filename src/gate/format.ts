/** Purpose: Cut a census to a limit and render it as a short text table; the JSON form is the census itself. */
import type { Census, RuleRow } from "./census";
import { FLAGS } from "./census";
import type { Coverage, CoverageKind } from "./coverage";

const KINDS: readonly CoverageKind[] = ["modules", "declarations", "importEdges", "callEdges"];

/** Rows that need a look come first, so the limit cuts the healthy ones. */
export const limitCensus = (census: Census, limit: number): Census => {
  const rules = [...census.rules].sort((left, right) => FLAGS.indexOf(left.flag) - FLAGS.indexOf(right.flag));
  const truncated = Object.fromEntries(Object.entries({
    folders: census.coverage.folders.length - limit,
    byRule: census.coverage.byRule.length - limit,
    rules: rules.length - limit,
    staleEntries: (census.baseline?.stale.length ?? 0) - limit,
    uncovered: census.coverage.uncovered.length - limit,
  }).filter(([, cutOff]) => cutOff > 0));
  return {
    ...census,
    baseline: census.baseline === undefined ? undefined : { ...census.baseline, stale: census.baseline.stale.slice(0, limit) },
    coverage: {
      ...census.coverage, byRule: census.coverage.byRule.slice(0, limit),
      folders: census.coverage.folders.slice(0, limit), uncovered: census.coverage.uncovered.slice(0, limit),
    },
    rules: rules.slice(0, limit),
    ...(Object.keys(truncated).length > 0 ? { truncated } : {}),
  };
};

const funnelOf = (row: RuleRow): string => row.scope === undefined ? "-" : row.funnel.map(({ count }) => String(count)).join(">");

const table = (rows: readonly (readonly string[])[]): string[] => {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => row[column].length)));
  return rows.map((row) => row.map((cell, column) => cell.padEnd(widths[column])).join("  ").trimEnd());
};

const tally = (coverage: Coverage, kind: CoverageKind): string => {
  const { total, covered, reportOnlyOnly } = coverage.kinds[kind];
  if (total === 0) return "0";
  const only = reportOnlyOnly > 0 ? `, ${String(reportOnlyOnly)} only by report-only rules` : "";
  return `${String(covered)}/${String(total)} (${String(Math.round((100 * covered) / total))}%)${only}`;
};

export const formatCensus = (census: Census): string => {
  const baseline = census.baseline === undefined ? ""
    : `; baseline ${census.baseline.file}: ${String(census.baseline.entries)} entries, ${String(census.baseline.stale.length)} stale`;
  const lines = [
    `Rules: ${String(census.summary.rules)} (${String(census.summary.gating)} gating, ${String(census.summary.unregistered)} unregistered)${baseline}`,
    ...table([
      ["RULE", "GATE", "FUNNEL", "TARGET", "NEW", "ACCEPTED", "STALE", "FLAG"],
      ...census.rules.map((row) => [
        row.id, row.gating ? "gating" : "report", funnelOf(row), row.target === undefined ? "-" : String(row.target.count),
        String(row.findings.new), String(row.findings.accepted), String(row.findings.stale), row.flag,
      ]),
    ]),
  ];
  const anchors = census.rules.flatMap(({ id, anchors }) => (anchors ?? []).map(({ name, state, count, location }) => [
    id, name, state, String(count), location === undefined ? "-" : `${location.file}:${String(location.line)}`,
  ]));
  if (anchors.length > 0) lines.push("", ...table([["RULE", "ANCHOR", "STATE", "MATCHES", "LOCATION"], ...anchors]));
  lines.push(
    "",
    "Graph coverage (nodes some rule selects or reads):",
    ...KINDS.map((kind) => `  ${kind.padEnd(13)} ${tally(census.coverage, kind)}`),
  );
  if (census.coverage.uncovered.length > 0) {
    lines.push("No rule touches:", ...census.coverage.uncovered.map(({ folder, nodes }) => `  ${folder} (${String(nodes)} nodes)`));
  }
  if (census.coverage.folders.length > 0) {
    lines.push("", ...table([
      ["FOLDER", "MODULES", "DECLARATIONS", "IMPORT EDGES", "CALL EDGES"],
      ...census.coverage.folders.map((row) => [row.folder, ...KINDS.map((kind) => `${String(row[kind].covered)}/${String(row[kind].total)}`)]),
    ]));
  }
  if (census.truncated !== undefined) {
    lines.push("", `Cut to the limit: ${Object.entries(census.truncated).map(([name, count]) => `${String(count)} more ${name}`).join(", ")}.`);
  }
  lines.push("", census.failures.length === 0 ? "Gate: passes." : `Gate: fails.\n${census.failures.map((failure) => `  ${failure}`).join("\n")}`);
  return lines.join("\n");
};
