/** Purpose: Render completed generic findings without inspecting source or applying policy. */
import type { ArchitectureFinding, FindingSource } from "../core";

type FindingGroup = [ArchitectureFinding, ...ArchitectureFinding[]];

const formatSource = ({ filePath, line, column }: FindingSource): string => {
  if (line === undefined) return filePath;
  if (column === undefined) return `${filePath}:${String(line)}`;
  return `${filePath}:${String(line)}:${String(column)}`;
};

const formatFindingGroup = (findings: FindingGroup): string => {
  const finding = findings[0];
  const occurrenceLabel = findings.length === 1 ? "occurrence" : "occurrences";

  return [
    `FINDING ${finding.ruleId} (${String(findings.length)} ${occurrenceLabel})`,
    "WHAT:",
    ...findings.map(({ source, what }) => `- ${formatSource(source)} — ${what}`),
    `WHY: ${finding.why}`,
    `HOW: ${finding.how}`,
  ].join("\n");
};

export const formatFinding = (finding: ArchitectureFinding): string => formatFindingGroup([finding]);

export const formatFindings = (findings: readonly ArchitectureFinding[]): string => {
  const groups = new Map<string, FindingGroup>();

  for (const finding of findings) {
    const key = JSON.stringify([finding.ruleId, finding.why, finding.how]);
    const group = groups.get(key);
    if (group) group.push(finding);
    else groups.set(key, [finding]);
  }

  return [...groups.values()].map(formatFindingGroup).join("\n\n");
};
