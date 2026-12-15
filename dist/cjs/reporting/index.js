"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.formatFindings = exports.formatFinding = void 0;
const formatSource = ({ filePath, line, column }) => {
    if (line === undefined)
        return filePath;
    if (column === undefined)
        return `${filePath}:${String(line)}`;
    return `${filePath}:${String(line)}:${String(column)}`;
};
const formatFindingGroup = (findings) => {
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
const formatFinding = (finding) => formatFindingGroup([finding]);
exports.formatFinding = formatFinding;
const formatFindings = (findings) => {
    const groups = new Map();
    for (const finding of findings) {
        const key = JSON.stringify([finding.ruleId, finding.why, finding.how]);
        const group = groups.get(key);
        if (group)
            group.push(finding);
        else
            groups.set(key, [finding]);
    }
    return [...groups.values()].map(formatFindingGroup).join("\n\n");
};
exports.formatFindings = formatFindings;
