/** Purpose: Count how much of the snapshot graph the rules look at, by node kind and folder, and name the regions no rule touches. */
import path from "node:path";

import type { Graph, Touched } from "../engine";
import { relationKey } from "../engine";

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
  readonly folders: readonly ({ readonly folder: string } & Tallies)[];
  /** The largest folders in which no rule touches any node. */
  readonly uncovered: readonly { readonly folder: string; readonly nodes: number }[];
}

/** What one rule looked at: its subject scope plus the queries it ran for evidence. */
export interface Contribution {
  readonly selector: string;
  readonly gating: boolean;
  readonly subjects: Touched;
  readonly evidence: readonly Touched[];
}

interface Node {
  readonly key: string;
  readonly file: string;
}

const KINDS: readonly CoverageKind[] = ["modules", "declarations", "importEdges", "callEdges"];

/** Only edges between collected entities can be walked, so only they count. */
const edgeNodes = (graph: Graph, kinds: readonly ("calls" | "imports" | "re-exports")[]): Node[] =>
  graph.relations(kinds).filter(({ resolved, to }) => resolved && to !== undefined)
    .map((relation) => ({ file: relation.location.file, key: relationKey(relation) }));

const universe = (graph: Graph): Record<CoverageKind, Node[]> => ({
  callEdges: edgeNodes(graph, ["calls"]),
  declarations: graph.entities("declaration").map(({ id, location }) => ({ file: location.file, key: id })),
  importEdges: edgeNodes(graph, ["imports", "re-exports"]),
  modules: graph.entities("module").map(({ id, location }) => ({ file: location.file, key: id })),
});

const touchedKeys = ({ entities, relations }: Touched): Record<CoverageKind, string[]> => ({
  callEdges: relations.filter(({ kind, resolved, to }) => kind === "calls" && resolved && to !== undefined).map(relationKey),
  declarations: entities.filter(({ kind }) => kind === "declaration").map(({ id }) => id),
  importEdges: relations.filter(({ kind, resolved, to }) => (kind === "imports" || kind === "re-exports") && resolved && to !== undefined).map(relationKey),
  modules: entities.filter(({ kind }) => kind === "module").map(({ id }) => id),
});

const folders = (file: string): string[] => {
  const chain = ["."];
  for (let folder = path.posix.dirname(file); folder !== "."; folder = path.posix.dirname(folder)) chain.splice(1, 0, folder);
  return chain;
};

type Counts = Record<CoverageKind, { total: number; covered: number; reportOnlyOnly: number }>;

const blank = (): Counts => Object.fromEntries(KINDS.map((kind) => [kind, { covered: 0, reportOnlyOnly: 0, total: 0 }])) as Counts;

const keysByKind = (): Record<CoverageKind, Set<string>> =>
  Object.fromEntries(KINDS.map((kind) => [kind, new Set<string>()])) as Record<CoverageKind, Set<string>>;

export const measureCoverage = (graph: Graph, contributions: readonly Contribution[]): Coverage => {
  const gated = keysByKind();
  const reported = keysByKind();
  const byRule = contributions.map(({ selector, gating, subjects, evidence }) => {
    const subjectKeys = touchedKeys(subjects);
    const evidenceByEvaluation = evidence.map(touchedKeys);
    const evidenceKeys = keysByKind();
    for (const keys of evidenceByEvaluation) for (const kind of KINDS) for (const key of keys[kind]) evidenceKeys[kind].add(key);
    const tally = (sets: readonly Readonly<Record<CoverageKind, Iterable<string>>>[]): Tallies => Object.fromEntries(KINDS.map((kind) => {
      const keys = new Set(sets.flatMap((set) => [...set[kind]]));
      return [kind, { covered: keys.size, reportOnlyOnly: 0, total: keys.size }];
    })) as Tallies;
    for (const kind of KINDS) {
      for (const key of new Set([...subjectKeys[kind], ...evidenceKeys[kind]])) (gating ? gated : reported)[kind].add(key);
    }
    return {
      evidence: tally([evidenceKeys]), evidenceKeys: Object.fromEntries(KINDS.map((kind) => [kind, [...evidenceKeys[kind]]])) as Record<CoverageKind, string[]>,
      selector, subjectKeys, subjects: tally([subjectKeys]),
    };
  });
  const byFolder = new Map<string, Counts>();
  const nodes = universe(graph);
  for (const kind of KINDS) {
    for (const { key, file } of nodes[kind]) {
      const isGated = gated[kind].has(key);
      const isCovered = isGated || reported[kind].has(key);
      for (const folder of folders(file)) {
        const counts = byFolder.get(folder) ?? blank();
        byFolder.set(folder, counts);
        counts[kind].total += 1;
        if (isCovered) counts[kind].covered += 1;
        if (isCovered && !isGated) counts[kind].reportOnlyOnly += 1;
      }
    }
  }
  const size = (tallies: Tallies): number => KINDS.reduce((sum, kind) => sum + tallies[kind].total, 0);
  const gap = (tallies: Tallies): number => size(tallies) - KINDS.reduce((sum, kind) => sum + tallies[kind].covered, 0);
  const rows = [...byFolder].filter(([folder]) => folder !== ".").map(([folder, tallies]) => ({ folder, ...tallies }))
    .sort((left, right) => gap(right) - gap(left) || left.folder.localeCompare(right.folder));
  const dark = new Set([...byFolder].filter(([, tallies]) => size(tallies) > 0 && gap(tallies) === size(tallies)).map(([folder]) => folder));
  const uncovered = [...byFolder].filter(([folder]) => dark.has(folder) && (folder === "." || !dark.has(path.posix.dirname(folder))))
    .map(([folder, tallies]) => ({ folder, nodes: size(tallies) }));
  return { byRule, folders: rows, kinds: byFolder.get(".") ?? blank(), uncovered };
};
