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

const keyOf = (rule: string, path: string, what: string): string => JSON.stringify([rule, path, what]);

export const matchBaseline = (findings: readonly ArchitectureFinding[], entries: readonly BaselineEntry[]): BaselineMatch => {
  const budget = new Map<string, { entry: BaselineEntry; left: number }>();
  for (const entry of entries) {
    const key = keyOf(entry.rule, entry.path, entry.what);
    const held = budget.get(key);
    if (held === undefined) budget.set(key, { entry, left: entry.count ?? 1 });
    else held.left += entry.count ?? 1;
  }
  const fresh: ArchitectureFinding[] = [];
  const accepted: ArchitectureFinding[] = [];
  const acceptedIndexes: number[] = [];
  findings.forEach((finding, index) => {
    const held = budget.get(keyOf(finding.ruleId, finding.source.filePath, finding.what));
    if (held === undefined || held.left === 0) fresh.push(finding);
    else {
      held.left -= 1;
      accepted.push(finding);
      acceptedIndexes.push(index);
    }
  });
  const stale = [...budget.values()].filter(({ left }) => left > 0).map(({ entry, left }) => ({ ...entry, count: left }));
  return { accepted, acceptedIndexes, fresh, stale };
};
