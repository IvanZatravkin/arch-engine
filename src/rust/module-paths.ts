/** Purpose: Resolve one authored crate-relative path per file module, or identify paths made ambiguous by mounts. */
export interface ModulePathNode {
  readonly key: string;
  readonly isCrateRoot: boolean;
  readonly recovered: boolean;
}

export interface ModulePathEdge {
  readonly from: string;
  readonly to: string;
  readonly suffix: string;
}

export interface ModulePathResult {
  readonly paths: ReadonlyMap<string, string>;
  readonly uncertain: ReadonlyMap<string, string>;
}

/** A node can move only unseen -> unique -> ambiguous, so even cyclic module edges terminate. */
export const resolveModulePaths = (
  nodes: readonly ModulePathNode[],
  edges: readonly ModulePathEdge[],
): ModulePathResult => {
  const paths = new Map<string, string>();
  const ambiguous = new Set<string>();
  const conflicts = new Map<string, Set<string>>();
  for (const node of nodes) if (node.isCrateRoot) paths.set(node.key, "crate");
  let changed = true;
  while (changed) {
    changed = false;
    for (const { from, suffix, to } of edges) {
      if (ambiguous.has(from)) {
        if (!ambiguous.has(to)) { ambiguous.add(to); paths.delete(to); changed = true; }
        continue;
      }
      const parent = paths.get(from);
      if (parent === undefined || ambiguous.has(to)) continue;
      const candidate = `${parent}::${suffix}`;
      const existing = paths.get(to);
      if (existing === undefined) { paths.set(to, candidate); changed = true; }
      else if (existing !== candidate) {
        conflicts.set(to, new Set([...(conflicts.get(to) ?? []), existing, candidate]));
        paths.delete(to); ambiguous.add(to); changed = true;
      }
    }
  }

  const uncertain = new Map<string, string>();
  const outgoing = new Map<string, ModulePathEdge[]>();
  for (const edge of edges) outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge]);
  const queue = nodes.filter(({ recovered }) => recovered).map(({ key }) => key);
  for (const key of queue) uncertain.set(key, "a recovered ancestor may hide a module mount");
  for (let index = 0; index < queue.length; index += 1) {
    const from = queue[index]!;
    for (const { to } of outgoing.get(from) ?? []) {
      if (uncertain.has(to)) continue;
      uncertain.set(to, "a recovered ancestor may hide a module mount");
      queue.push(to);
    }
  }
  for (const key of ambiguous) {
    const values = conflicts.get(key);
    uncertain.set(key, values === undefined
      ? "an ancestor has conflicting authored module paths"
      : `conflicting authored module paths: ${[...values].sort().join(", ")}`);
  }
  for (const key of uncertain.keys()) paths.delete(key);
  return { paths, uncertain };
};
