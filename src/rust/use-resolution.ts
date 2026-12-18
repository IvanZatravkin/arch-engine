/** Purpose: Shared ModNode prefix walker, imported-origin lookup, and site/limit helpers for Rust use resolution. */
import { diagnosticError, type ConsumerEdgeFact } from "../querying";
import type { RustUseSiteFact } from "../querying/source-tree-facts";

import type { RustCrateInput, RustCrateUseDependency } from "./modules";
import type { ModNode } from "./use-tree";

export type UseOutcome =
  | { readonly kind: "local"; readonly target: ModNode; readonly isModuleTarget: boolean; readonly itemName?: string }
  | { readonly kind: "unverified"; readonly target: ModNode; readonly moduleId: string; readonly name: string }
  | { readonly kind: "external" }
  | { readonly kind: "unresolved"; readonly reason?: string };

export type PrefixOutcome =
  | { readonly kind: "outcome"; readonly outcome: UseOutcome }
  | { readonly kind: "module"; readonly current: ModNode; readonly rem: readonly string[] }
  | { readonly kind: "imported-item"; readonly target: ModNode; readonly name: string; readonly unverified?: boolean; readonly rem: readonly string[] };

export interface UseResolutionContext {
  readonly modNodes: ReadonlyMap<string, ModNode>;
  readonly crateByManifest: ReadonlyMap<string, RustCrateInput>;
  readonly libRootByManifest: ReadonlyMap<string, ModNode>;
  readonly rootMacros: ReadonlyMap<string, ReadonlySet<string>>;
  readonly dependencies: readonly RustCrateUseDependency[];
  readonly crates: readonly RustCrateInput[];
  readonly throwOnRootSuper: boolean;
}

export const BUILTIN_CRATES = new Set(["std", "core", "alloc", "proc_macro", "test"]);
export const crateIdent = (id: string): string => id.replace(/-/gu, "_");

const scopedImport = (mod: ModNode, name: string, scopeKey?: string) => {
  for (let scope = scopeKey; scope !== undefined;) {
    const imported = mod.scopedImportedSymbols.get(scope)?.get(name);
    if (imported !== undefined) return imported;
    const parent = /^(.*):\d+:\d+$/u.exec(scope);
    scope = parent?.[1];
  }
  return mod.importedSymbols.get(name);
};

export const createUseResolutionContext = (
  modNodes: ReadonlyMap<string, ModNode>,
  dependencies: readonly RustCrateUseDependency[],
  crates: readonly RustCrateInput[],
  throwOnRootSuper: boolean,
): UseResolutionContext => {
  const crateByManifest = new Map(crates.map((crate) => [crate.manifest, crate]));
  const libRootByManifest = new Map<string, ModNode>();
  for (const crate of crates) {
    const roots = [...modNodes.values()].filter(({ crateManifest, parent }) => crateManifest === crate.manifest && parent === undefined);
    const libNode = roots.find(({ filePath }) =>
      (crate.libRoot !== undefined && filePath === crate.libRoot) ||
      filePath === "src/lib.rs" || filePath.endsWith("/src/lib.rs") ||
      (crate.libRoot === undefined && crate.targetRoots[0] === filePath));
    if (libNode !== undefined) libRootByManifest.set(crate.manifest, libNode);
  }
  const rootMacros = new Map<string, Set<string>>();
  for (const mod of modNodes.values()) {
    if (mod.exportedMacros.size === 0) continue;
    const target = rootMacros.get(mod.rootId) ?? new Set<string>();
    for (const macroName of mod.exportedMacros) target.add(macroName);
    rootMacros.set(mod.rootId, target);
  }
  return { crateByManifest, crates, dependencies, libRootByManifest, modNodes, rootMacros, throwOnRootSuper };
};

export const resolveImportedOrigin = (modNodes: ReadonlyMap<string, ModNode>, startMod: ModNode, startName: string) => {
  let cur = startMod;
  let name = startName;
  const seen = new Set<string>();
  while (true) {
    const key = `${cur.id}\0${name}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    if (cur.localDecls.has(name)) return { itemName: name, origin: cur };
    const imp = cur.importedSymbols.get(name);
    if (!imp || imp.isModule) return undefined;
    const next = modNodes.get(imp.targetId);
    if (!next) return undefined;
    if (imp.unverified) return { itemName: imp.itemName ?? name, origin: next, unverified: true };
    cur = next;
    name = imp.itemName ?? name;
  }
};

const isAncestor = (ancestor: ModNode, mod: ModNode): boolean => {
  for (let current: ModNode | undefined = mod; current !== undefined; current = current.parent) {
    if (current === ancestor) return true;
  }
  return false;
};

export const resolveModulePrefix = (
  ctx: UseResolutionContext,
  mod: ModNode,
  segs: readonly string[],
  scopeKey?: string,
): PrefixOutcome => {
  const leadingRoot = segs[0] === "::";
  const clean = leadingRoot ? segs.slice(1) : segs;
  const first = clean[0];
  if (!first) return { kind: "outcome", outcome: { kind: "unresolved" } };
  const crate = mod.crateManifest ? ctx.crateByManifest.get(mod.crateManifest) : undefined;
  let cur: ModNode | undefined;
  let idx = 1;
  if (!leadingRoot && first === "crate") cur = ctx.modNodes.get(mod.rootId);
  else if (!leadingRoot && first === "self") cur = mod;
  else if (!leadingRoot && first === "super") {
    cur = mod.parent;
    while (idx < clean.length && clean[idx] === "super") {
      cur = cur?.parent;
      idx += 1;
    }
    if (!cur) {
      if (ctx.throwOnRootSuper) throw diagnosticError(
        `\`${segs.join("::")}\` in ${mod.filePath} climbs above its crate root.`,
        "`super` names the parent module, and a crate root has none.",
        "Remove a `super` segment or use a `crate::` path.",
      );
      return { kind: "outcome", outcome: { kind: "unresolved" } };
    }
  } else if (!leadingRoot && mod.children.has(first)) cur = mod.children.get(first);
  else if (!leadingRoot && mod.unmodelledChildren.has(first)) {
    return { kind: "outcome", outcome: { kind: "unresolved", reason: mod.unmodelledChildren.get(first) } };
  } else if (crate !== undefined && first === crateIdent(crate.name ?? crate.id) && ctx.libRootByManifest.has(crate.manifest)) {
    cur = ctx.libRootByManifest.get(crate.manifest);
  } else if (mod.crateManifest !== undefined && ctx.dependencies.some(({ fromManifest, alias }) => fromManifest === mod.crateManifest && alias === first)) {
    const dep = ctx.dependencies.find(({ fromManifest, alias }) => fromManifest === mod.crateManifest && alias === first)!;
    cur = ctx.libRootByManifest.get(dep.toManifest) ?? [...ctx.modNodes.values()].find(({ crateManifest, parent }) => crateManifest === dep.toManifest && parent === undefined);
    if (!cur) return { kind: "outcome", outcome: { kind: "unresolved" } };
  } else if (crate?.depIdents?.get(first) === null || BUILTIN_CRATES.has(first)) {
    return { kind: "outcome", outcome: { kind: "external" } };
  } else if (!leadingRoot && scopedImport(mod, first, scopeKey) !== undefined) {
    const imp = scopedImport(mod, first, scopeKey)!;
    if (!imp.isModule) {
      const target = ctx.modNodes.get(imp.targetId);
      if (!target) return { kind: "outcome", outcome: { kind: "unresolved" } };
      return { kind: "imported-item", name: imp.itemName ?? first, rem: clean, target, ...(imp.unverified ? { unverified: true } : {}) };
    }
    cur = ctx.modNodes.get(imp.targetId);
  } else if (!leadingRoot && mod.localDecls.has(first)) return { current: mod, kind: "module", rem: clean };
  else if (ctx.crates.length === 0 && !leadingRoot) return { kind: "outcome", outcome: { kind: "external" } };
  else return { kind: "outcome", outcome: { kind: "unresolved" } };

  if (!cur) return { kind: "outcome", outcome: { kind: "unresolved" } };
  let current: ModNode = cur;
  while (idx < clean.length) {
    const segment = clean[idx]!;
    if (segment === "self" || segment === "*") { idx += 1; continue; }
    let nextChild: ModNode | undefined = current.children.get(segment) ?? current.reexportedModules.get(segment);
    if (nextChild === undefined) {
      if (current.unmodelledChildren.has(segment)) {
        return { kind: "outcome", outcome: { kind: "unresolved", reason: current.unmodelledChildren.get(segment) } };
      }
      const imported = current.importedSymbols.get(segment);
      if (!imported?.isModule) break;
      if (isAncestor(current, mod)) nextChild = ctx.modNodes.get(imported.targetId);
      if (nextChild === undefined) return { kind: "outcome", outcome: { kind: "unresolved" } };
    }
    current = nextChild;
    idx += 1;
  }
  return { current, kind: "module", rem: clean.slice(idx) };
};

export const recordResolvedImport = (
  mod: ModNode,
  localName: string,
  pub: boolean,
  moduleScope: boolean,
  scopeKey: string,
  res: Extract<UseOutcome, { readonly kind: "local" | "unverified" | "external" }>,
): boolean => {
  if (res.kind === "external") {
    if (!pub || mod.reexportedExternalItems.has(localName)) return false;
    mod.reexportedExternalItems.add(localName);
    return true;
  }
  let changed = false;
  const isModule = res.kind === "local" && res.isModuleTarget;
  const imports = moduleScope ? mod.importedSymbols : (mod.scopedImportedSymbols.get(scopeKey) ?? new Map());
  const next = {
    isModule, itemName: res.kind === "local" ? (res.itemName ?? localName) : res.name,
    targetId: res.target.id, ...(res.kind === "unverified" ? { unverified: true } : {}),
  };
  const prev = imports.get(localName);
  // Keep the first resolved binding so #[cfg]-alternate duplicate `use` items do not oscillate across fixpoint passes.
  if (prev === undefined || (prev.unverified && !next.unverified)) {
    imports.set(localName, next);
    changed = true;
  }
  if (!moduleScope) mod.scopedImportedSymbols.set(scopeKey, imports);
  if (pub && isModule && moduleScope && !mod.reexportedModules.has(localName)) {
    mod.reexportedModules.set(localName, res.target);
    changed = true;
  }
  return changed;
};

export interface UseEmissionSink {
  readonly limits: { readonly file: string; readonly line: number; readonly detail: string }[];
  readonly seenLimits: Set<string>;
  readonly useSites: Map<string, RustUseSiteFact>;
  readonly edges: Map<string, ConsumerEdgeFact>;
}

export const recordUseLimit = (sink: UseEmissionSink, file: string, line: number, detail: string): void => {
  const key = `${file}\0${line}\0${detail}`;
  if (sink.seenLimits.has(key)) return;
  sink.seenLimits.add(key);
  sink.limits.push({ detail, file, line });
};

export const recordUseSite = (sink: UseEmissionSink, site: RustUseSiteFact): void => {
  const key = `${site.filePath}\0${site.line}\0${site.column}\0${site.endLine}\0${site.endColumn}`;
  const existing = sink.useSites.get(key);
  if (existing === undefined) { sink.useSites.set(key, site); return; }
  const merged = existing.resolution === "unresolved" && site.resolution !== "unresolved" ? site : existing;
  sink.useSites.set(key, { ...merged, inCfgTest: existing.inCfgTest && site.inCfgTest });
};
