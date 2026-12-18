/** Purpose: Resolve Rust call paths through the module graph and resolved `use` bindings. */
import { resolveImportedOrigin, resolveModulePrefix, type UseOutcome, type UseResolutionContext } from "./use-resolution";
import type { ModNode, RawUse } from "./use-tree";
import type { RustRawCallPath } from "./call-paths";

export interface RustCallResolutionFact {
  readonly file: string;
  readonly endLine: number;
  readonly endColumn: number;
  readonly callKind: "function" | "method" | "macro";
  readonly methodName?: string;
  readonly text: string;
  readonly outcome: "resolved" | "external" | "dispatch" | "ambiguous" | "unresolved";
  readonly targetFile?: string;
  readonly targetName?: string;
  readonly detail?: string;
  readonly candidateCount?: number;
}

type ResolveSegments = (mod: ModNode, segments: readonly string[], scopeKey?: string) => UseOutcome;
type Item = { readonly file: string; readonly name: string };
type Matches = { readonly items: readonly Item[]; readonly external: boolean };

const useName = (use: RawUse): string | undefined => use.alias ??
  (use.segments.at(-1) === "self" ? use.segments.at(-2) : use.segments.at(-1));

const scopeChain = (scopeKey: string): ReadonlySet<string> => {
  const scopes = new Set<string>();
  for (let scope: string | undefined = scopeKey; scope !== undefined;) {
    scopes.add(scope);
    scope = /^(.*):\d+:\d+$/u.exec(scope)?.[1];
  }
  return scopes;
};

const choose = (matches: Matches): Pick<RustCallResolutionFact, "outcome" | "targetFile" | "targetName" | "candidateCount"> => {
  const count = matches.items.length + Number(matches.external);
  if (count > 1) return { candidateCount: count, outcome: "ambiguous" };
  if (matches.external) return { outcome: "external" };
  const item = matches.items[0];
  return item === undefined ? { outcome: "unresolved" } : { outcome: "resolved", targetFile: item.file, targetName: item.name };
};

const addItem = (items: Map<string, Item>, file: string, name: string): void => {
  items.set(`${file}\0${name}`, { file, name });
};

const findGlobExports = (
  mod: ModNode,
  name: string,
  modNodes: ReadonlyMap<string, ModNode>,
  resolveSegments: ResolveSegments,
  seen: Set<string>,
): Matches => {
  const key = `${mod.id}\0${name}`;
  if (seen.has(key)) return { external: false, items: [] };
  seen.add(key);
  const items = new Map<string, Item>();
  let external = false;
  if (mod.localDecls.has(name) || mod.exportedMacros.has(name)) addItem(items, mod.filePath, name);
  if (mod.reexportedExternalItems.has(name)) external = true;
  const imported = mod.importedSymbols.get(name);
  if (imported !== undefined && !imported.isModule) {
    const target = modNodes.get(imported.targetId);
    const origin = target === undefined ? undefined : resolveImportedOrigin(modNodes, target, imported.itemName ?? name);
    if (origin?.unverified) {
      const nested = findGlobExports(origin.origin, origin.itemName, modNodes, resolveSegments, seen);
      for (const item of nested.items) addItem(items, item.file, item.name);
      external ||= nested.external;
    } else if (origin !== undefined) addItem(items, origin.origin.filePath, origin.itemName);
    else if (target?.reexportedExternalItems.has(imported.itemName ?? name)) external = true;
  }
  for (const use of mod.rawUses.filter((entry) => entry.pub && entry.isWildcard)) {
    const result = resolveSegments(mod, use.segments, use.scopeKey);
    if (result.kind === "external") { external = true; continue; }
    if (result.kind !== "local" || !result.isModuleTarget) continue;
    const nested = findGlobExports(result.target, name, modNodes, resolveSegments, seen);
    for (const item of nested.items) addItem(items, item.file, item.name);
    external ||= nested.external;
  }
  return { external, items: [...items.values()] };
};

const associatedTypeCall = (
  mod: ModNode,
  segments: readonly string[],
  scopeKey: string,
  ctx: UseResolutionContext,
): boolean => {
  const prefix = resolveModulePrefix(ctx, mod, segments.slice(0, -1), scopeKey);
  if (prefix.kind === "module") return prefix.current.localTypes.has(prefix.rem.at(-1) ?? "");
  if (prefix.kind === "imported-item") return prefix.target.localTypes.has(prefix.name);
  return false;
};

/** Resolves call facts after the `use` fixpoint populated module and lexical bindings. */
export const resolveRustCalls = (
  modNodes: ReadonlyMap<string, ModNode>,
  ctx: UseResolutionContext,
  resolveSegments: ResolveSegments,
): readonly RustCallResolutionFact[] => {
  const resolveBinding = (mod: ModNode, name: string): Matches | undefined => {
    const binding = mod.importedSymbols.get(name);
    if (binding === undefined || binding.isModule) return undefined;
    const target = modNodes.get(binding.targetId);
    if (target === undefined) return { external: false, items: [] };
    const origin = resolveImportedOrigin(modNodes, target, binding.itemName ?? name);
    if (binding.unverified || origin?.unverified) {
      const base = origin?.origin ?? target;
      const itemName = origin?.itemName ?? binding.itemName ?? name;
      return findGlobExports(base, itemName, modNodes, resolveSegments, new Set());
    }
    if (origin !== undefined) return { external: false, items: [{ file: origin.origin.filePath, name: origin.itemName }] };
    return { external: target.reexportedExternalItems.has(binding.itemName ?? name), items: [] };
  };

  const exactExternalUse = (mod: ModNode, name: string, scopes: ReadonlySet<string>): boolean =>
    mod.rawUses.some((use) => !use.isWildcard && useName(use) === name && scopes.has(use.scopeKey) &&
      resolveSegments(mod, use.segments, use.scopeKey).kind === "external");

  const globImports = (mod: ModNode, name: string, scopes: ReadonlySet<string>): Matches => {
    const items = new Map<string, Item>();
    let external = false;
    for (const use of mod.rawUses.filter((entry) => entry.isWildcard && scopes.has(entry.scopeKey))) {
      const result = resolveSegments(mod, use.segments, use.scopeKey);
      if (result.kind === "external") { external = true; continue; }
      if (result.kind !== "local" || !result.isModuleTarget) continue;
      const found = findGlobExports(result.target, name, modNodes, resolveSegments, new Set());
      for (const item of found.items) addItem(items, item.file, item.name);
      external ||= found.external;
    }
    return { external, items: [...items.values()] };
  };

  const bareName = (mod: ModNode, call: RustRawCallPath): Pick<RustCallResolutionFact, "outcome" | "targetFile" | "targetName" | "candidateCount"> => {
    const name = call.segments[0]!;
    if (mod.localDecls.has(name) || mod.exportedMacros.has(name)) return { outcome: "resolved", targetFile: mod.filePath, targetName: name };
    const scopes = scopeChain(call.scopeKey);
    for (const scope of scopes) {
      const binding = mod.scopedImportedSymbols.get(scope)?.get(name);
      if (binding === undefined) continue;
      const target = modNodes.get(binding.targetId);
      if (target === undefined) return { outcome: "unresolved" };
      const origin = resolveImportedOrigin(modNodes, target, binding.itemName ?? name);
      if (binding.unverified || origin?.unverified) {
        const found = findGlobExports(origin?.origin ?? target, origin?.itemName ?? binding.itemName ?? name,
          modNodes, resolveSegments, new Set());
        return choose(found);
      }
      if (origin !== undefined) return { outcome: "resolved", targetFile: origin.origin.filePath, targetName: origin.itemName };
      if (target.reexportedExternalItems.has(binding.itemName ?? name)) return { outcome: "external" };
      return { outcome: "unresolved" };
    }
    const binding = resolveBinding(mod, name);
    if (binding !== undefined) return choose(binding);
    if (exactExternalUse(mod, name, scopes)) return { outcome: "external" };
    return choose(globImports(mod, name, scopes));
  };

  const resolveCall = (mod: ModNode, call: RustRawCallPath): RustCallResolutionFact => {
    const base = {
      callKind: call.callKind, endColumn: call.endColumn, endLine: call.endLine, file: call.file, text: call.text,
      ...(call.methodName === undefined ? {} : { methodName: call.methodName }),
    };
    if (call.callKind === "method" || call.segments.length === 0) return { ...base, outcome: "dispatch" };
    if (call.segments.length === 1) return { ...base, ...bareName(mod, call) };
    const result = resolveSegments(mod, call.segments, call.scopeKey);
    if (result.kind === "external") return { ...base, outcome: "external" };
    if (result.kind === "unverified") {
      const found = findGlobExports(result.target, result.name, modNodes, resolveSegments, new Set());
      return { ...base, ...choose(found) };
    }
    if (result.kind === "local" && !result.isModuleTarget && result.itemName !== undefined) {
      if (result.target.reexportedExternalItems.has(result.itemName)) return { ...base, outcome: "external" };
      return { ...base, outcome: "resolved", targetFile: result.target.filePath, targetName: result.itemName };
    }
    if (associatedTypeCall(mod, call.segments, call.scopeKey, ctx)) {
      return { ...base, detail: "associated function not resolved", outcome: "unresolved" };
    }
    return { ...base, ...(result.kind === "unresolved" && result.reason ? { detail: result.reason } : {}), outcome: "unresolved" };
  };

  return [...modNodes.values()].flatMap((mod) => mod.rawCalls.map((call) => resolveCall(mod, call)));
};
