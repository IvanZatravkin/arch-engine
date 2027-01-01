"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.formatCensus = exports.limitCensus = void 0;
const census_1 = require("./census");
const KINDS = ["modules", "declarations", "importEdges", "callEdges"];
/** Rows that need a look come first, so the limit cuts the healthy ones. */
const limitCensus = (census, limit) => {
    const bySelector = new Map();
    for (const entry of census.coverage.byRule) {
        const bucket = bySelector.get(entry.selector);
        if (bucket === undefined)
            bySelector.set(entry.selector, [entry]);
        else
            bucket.push(entry);
    }
    const paired = census.rules
        .map((rule) => ({ coverage: rule.scope === undefined ? undefined : bySelector.get(rule.id)?.shift(), rule }))
        .sort((left, right) => census_1.FLAGS.indexOf(left.rule.flag) - census_1.FLAGS.indexOf(right.rule.flag));
    const shown = paired.slice(0, limit);
    const shownRules = shown.map(({ rule }) => rule);
    const byRule = shown.flatMap(({ coverage }) => coverage === undefined ? [] : [coverage]);
    const staleCount = census.baseline === undefined ? 0 : (census.baseline.staleCount ?? census.baseline.stale.length);
    const shownStale = census.baseline === undefined ? [] : census.baseline.stale.slice(0, limit);
    const shownFolders = census.coverage.folders.slice(0, limit);
    const shownUncovered = census.coverage.uncovered.slice(0, limit);
    const prior = census.truncated ?? {};
    const truncated = Object.fromEntries(Object.entries({
        ...prior,
        byRule: (prior.byRule ?? 0) + (census.coverage.byRule.length - byRule.length),
        folders: (prior.folders ?? 0) + (census.coverage.folders.length - shownFolders.length),
        rules: (prior.rules ?? 0) + (paired.length - shownRules.length),
        // staleCount already tracks the pre-limit total, so repeated calls must not add the difference again.
        staleEntries: Math.max(prior.staleEntries ?? 0, staleCount - shownStale.length),
        uncovered: (prior.uncovered ?? 0) + (census.coverage.uncovered.length - shownUncovered.length),
    }).filter(([, cutOff]) => cutOff > 0));
    return {
        ...census,
        baseline: census.baseline === undefined ? undefined : { ...census.baseline, staleCount, stale: shownStale },
        coverage: { ...census.coverage, byRule, folders: shownFolders, uncovered: shownUncovered },
        rules: shownRules,
        ...(Object.keys(truncated).length > 0 ? { truncated } : {}),
    };
};
exports.limitCensus = limitCensus;
const funnelOf = (row) => row.scope === undefined ? "-" : row.funnel.map(({ count }) => String(count)).join(">");
const table = (rows) => {
    const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => row[column].length)));
    return rows.map((row) => row.map((cell, column) => cell.padEnd(widths[column])).join("  ").trimEnd());
};
const tally = (coverage, kind) => {
    const { total, covered, reportOnlyOnly } = coverage.kinds[kind];
    if (total === 0)
        return "0";
    const only = reportOnlyOnly > 0 ? `, ${String(reportOnlyOnly)} only by report-only rules` : "";
    return `${String(covered)}/${String(total)} (${String(Math.round((100 * covered) / total))}%)${only}`;
};
const formatCensus = (census) => {
    const staleCount = census.baseline === undefined ? 0 : (census.baseline.staleCount ?? census.baseline.stale.length);
    const baseline = census.baseline === undefined ? ""
        : `; baseline ${census.baseline.file}: ${String(census.baseline.entries)} entries, ${String(staleCount)} stale`;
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
    if (anchors.length > 0)
        lines.push("", ...table([["RULE", "ANCHOR", "STATE", "MATCHES", "LOCATION"], ...anchors]));
    lines.push("", "Graph coverage (nodes some rule selects or reads):", ...KINDS.map((kind) => `  ${kind.padEnd(13)} ${tally(census.coverage, kind)}`));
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
exports.formatCensus = formatCensus;
