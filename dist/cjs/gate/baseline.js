"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.matchBaseline = void 0;
const keyOf = (rule, path, what) => JSON.stringify([rule, path, what]);
const matchBaseline = (findings, entries) => {
    const budget = new Map();
    for (const entry of entries) {
        const key = keyOf(entry.rule, entry.path, entry.what);
        const held = budget.get(key);
        if (held === undefined)
            budget.set(key, { entry, left: entry.count ?? 1 });
        else
            held.left += entry.count ?? 1;
    }
    const fresh = [];
    const accepted = [];
    const acceptedIndexes = [];
    findings.forEach((finding, index) => {
        const held = budget.get(keyOf(finding.ruleId, finding.source.filePath, finding.what));
        if (held === undefined || held.left === 0)
            fresh.push(finding);
        else {
            held.left -= 1;
            accepted.push(finding);
            acceptedIndexes.push(index);
        }
    });
    const stale = [...budget.values()].filter(({ left }) => left > 0).map(({ entry, left }) => ({ ...entry, count: left }));
    return { accepted, acceptedIndexes, fresh, stale };
};
exports.matchBaseline = matchBaseline;
