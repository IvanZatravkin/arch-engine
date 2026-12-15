/** Purpose: Reduce captured Git records into uniquely keyed, measured HEAD file evidence. */
import { changeKey, parseNameStatus, parseNumstat, type GitHistoryCapture } from "../snapshot/git-history";
import type { ProviderOutput } from "./store";
import type { Entity, Limit } from "./schema";

interface Totals {
  added: number;
  deleted: number;
  unknown: boolean;
  introducedAt?: string;
}

/** `headPaths` is the complete HEAD inventory, including known paths whose text was not captured. */
export const historyEvidence = (history: GitHistoryCapture, headPaths: readonly string[]): ProviderOutput => {
  const prefix = history.pathPrefix ?? "";
  // Follow renames in repository-wide coordinates while keeping the snapshot-relative keys.
  const live = new Map(headPaths.map((filePath) => [prefix + filePath, filePath]));
  const totals = new Map<string, Totals>();
  const seenCommits = new Set<string>();
  let parent = history.base;
  for (const commit of history.commits) {
    if (seenCommits.has(commit.id) || commit.parent !== parent) throw new Error("Captured history is not a first-parent chain");
    seenCommits.add(commit.id);
    parent = commit.id;
  }
  if (parent !== history.head) throw new Error("Captured history does not reach its pinned head");

  for (const commit of [...history.commits].reverse()) {
    const changes = parseNameStatus(commit.nameStatus);
    const counts = parseNumstat(commit.numstat);
    const bound = changes.map((change) => ({ ...change, headPath: live.get(change.path), lineCounts: counts.get(changeKey(change)) }));
    for (const change of bound) {
      if (change.headPath === undefined || change.status === "deleted") continue;
      const total = totals.get(change.headPath) ?? { added: 0, deleted: 0, unknown: false };
      if (change.lineCounts === undefined || change.lineCounts.added === null || change.lineCounts.deleted === null) total.unknown = true;
      else {
        total.added += change.lineCounts.added;
        total.deleted += change.lineCounts.deleted;
        if (!Number.isSafeInteger(total.added) || !Number.isSafeInteger(total.deleted)) total.unknown = true;
      }
      if (change.status === "added") total.introducedAt = commit.id;
      totals.set(change.headPath, total);
    }
    for (const change of bound) if (change.status === "added" || change.status === "renamed") live.delete(change.path);
    for (const change of bound) {
      if (change.status === "renamed" && change.headPath !== undefined) live.set(change.previousPath!, change.headPath);
    }
  }

  const entities: Entity[] = [];
  const limits: Limit[] = [];
  const limitScopes = new Map<Limit, { readonly families: readonly string[]; readonly paths: readonly string[] }>();
  const family = "git-history-by-file";
  for (const filePath of [...headPaths].sort()) {
    const total = totals.get(filePath);
    if (!total?.introducedAt) continue;
    if (total.unknown) {
      const limit: Limit = { kind: "not-collected", provider: "git-history", location: { file: filePath }, detail: `Churn for ${filePath} is unknown because Git line counts are missing or binary.` };
      limits.push(limit);
      limitScopes.set(limit, { families: [family], paths: [filePath] });
      continue;
    }
    const churn = total.added + total.deleted;
    if (!Number.isSafeInteger(churn)) {
      const limit: Limit = { kind: "not-collected", provider: "git-history", location: { file: filePath }, detail: `Churn for ${filePath} exceeds the safe integer range.` };
      limits.push(limit);
      limitScopes.set(limit, { families: [family], paths: [filePath] });
      continue;
    }
    entities.push({
      id: `git-history:file:${filePath}`,
      kind: "extension",
      subkind: family,
      name: filePath,
      location: { file: filePath, line: 1, column: 1 },
      provider: "git-history",
      certainty: "syntax",
      attrs: { joinKey: filePath, churn, addedLines: total.added, deletedLines: total.deleted, introducedAt: total.introducedAt },
    });
  }
  return {
    provider: "git-history",
    entities,
    relations: [],
    limits,
    limitScopes,
    collected: new Set([family]),
    universe: [...headPaths],
  };
};
