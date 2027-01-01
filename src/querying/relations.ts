/** Purpose: Expose directory and module graph relations without project policy. */
import path from "node:path";

import type { ConsumerEdgeFact, SourceDirectoryFact, SourceTreeFacts } from "./index";

const ancestorsOf = (directory: string): string[] => {
  if (directory === "" || directory === ".") return [];
  const result: string[] = [];
  let parent = path.posix.dirname(directory);
  while (parent !== ".") {
    result.push(parent);
    parent = path.posix.dirname(parent);
  }
  result.push(".");
  return result;
};

export const isWithin = (pathName: string, directory: string): boolean =>
  directory === "." || pathName === directory || pathName.startsWith(`${directory}/`);

export class GraphRelations {
  private readonly directories: ReadonlyMap<string, SourceDirectoryFact>;
  private readonly edges: readonly ConsumerEdgeFact[];

  constructor(tree: SourceTreeFacts) {
    this.directories = new Map(tree.directories.map((directory) => [directory.directoryPath, directory]));
    this.edges = tree.consumers;
  }

  stronglyConnectedComponents(edges: readonly ConsumerEdgeFact[] = this.edges): readonly {
    readonly modules: readonly string[];
    readonly witness: readonly ConsumerEdgeFact[];
  }[] {
    const vertices = [...new Set(edges.flatMap(({ consumer, target }) => [consumer, target]))].sort();
    const outgoing = new Map<string, ConsumerEdgeFact[]>();
    for (const edge of edges) outgoing.set(edge.consumer, [...(outgoing.get(edge.consumer) ?? []), edge]);
    const index = new Map<string, number>();
    const low = new Map<string, number>();
    const stack: string[] = [];
    const onStack = new Set<string>();
    const components: string[][] = [];
    let next = 0;
    const visit = (vertex: string): void => {
      index.set(vertex, next);
      low.set(vertex, next);
      next += 1;
      stack.push(vertex);
      onStack.add(vertex);
      for (const edge of outgoing.get(vertex) ?? []) {
        if (!index.has(edge.target)) {
          visit(edge.target);
          low.set(vertex, Math.min(low.get(vertex) ?? 0, low.get(edge.target) ?? 0));
        } else if (onStack.has(edge.target)) {
          low.set(vertex, Math.min(low.get(vertex) ?? 0, index.get(edge.target) ?? 0));
        }
      }
      if (low.get(vertex) !== index.get(vertex)) return;
      const component: string[] = [];
      let member = "";
      while (member !== vertex) {
        member = stack.pop() ?? vertex;
        onStack.delete(member);
        component.push(member);
      }
      components.push(component.sort());
    };
    for (const vertex of vertices) if (!index.has(vertex)) visit(vertex);
    return components
      .filter((modules) => modules.length > 1 || edges.some(({ consumer, target }) => consumer === modules[0] && target === modules[0]))
      .sort((left, right) => (left[0] ?? "").localeCompare(right[0] ?? ""))
      .map((modules) => ({
        modules,
        witness: edges.filter(({ consumer, target }) => modules.includes(consumer) && modules.includes(target)).sort((left, right) =>
          `${left.consumer}:${left.target}:${left.line}`.localeCompare(`${right.consumer}:${right.target}:${right.line}`),
        ).slice(0, modules.length),
      }));
  }

  children(directory: string): readonly string[] {
    return this.directories.get(directory)?.childDirectories ?? [];
  }

  parent(directory: string): string | undefined {
    if (directory === "" || directory === ".") return undefined;
    const parent = path.posix.dirname(directory);
    return !this.directories.has(parent) ? undefined : parent;
  }

  ancestors(directory: string): readonly string[] {
    return ancestorsOf(directory).filter((candidate) => this.directories.has(candidate));
  }

  descendants(directory: string): readonly string[] {
    return [...this.directories.keys()]
      .filter((candidate) => candidate !== directory && isWithin(candidate, directory))
      .sort();
  }

  siblings(directory: string): readonly string[] {
    const parent = this.parent(directory);
    return parent === undefined ? [] : this.children(parent).filter((candidate) => candidate !== directory);
  }

  commonAncestor(left: string, right: string): string | undefined {
    const leftParts = left === "." ? [] : left.split("/");
    const rightParts = right === "." ? [] : right.split("/");
    const length = Math.min(leftParts.length, rightParts.length);
    let index = 0;
    while (index < length && leftParts[index] === rightParts[index]) index += 1;
    const candidate = index === 0 ? "." : leftParts.slice(0, index).join("/");
    return this.directories.has(candidate) ? candidate : undefined;
  }

  dependencies(filePath: string, includeTypeOnly = true): readonly string[] {
    return this.targets(
      this.edges.filter(({ consumer, typeOnly }) =>
        consumer === filePath && (includeTypeOnly || !typeOnly),
      ),
    );
  }

  dependents(filePath: string, includeTypeOnly = true): readonly string[] {
    return this.sources(
      this.edges.filter(({ target, typeOnly }) =>
        target === filePath && (includeTypeOnly || !typeOnly),
      ),
    );
  }

  reachable(filePath: string, direction: "dependencies" | "dependents" = "dependencies"): readonly string[] {
    const visited = new Set<string>();
    const pending = [filePath];
    while (pending.length > 0) {
      const current = pending.shift();
      if (current === undefined) continue;
      const next = direction === "dependencies" ? this.dependencies(current) : this.dependents(current);
      for (const target of next) {
        if (visited.has(target)) continue;
        visited.add(target);
        pending.push(target);
      }
    }
    return [...visited].sort();
  }

  private targets(edges: readonly ConsumerEdgeFact[]): readonly string[] {
    return [...new Set(edges.map(({ target }) => target))];
  }

  private sources(edges: readonly ConsumerEdgeFact[]): readonly string[] {
    return [...new Set(edges.map(({ consumer }) => consumer))];
  }
}
