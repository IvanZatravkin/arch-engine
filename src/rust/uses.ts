/** Purpose: Two-pass Rust `use` resolution across modules, inline `mod`s, `pub use` re-exports, and Cargo crates. */
import type { ConsumerEdgeFact } from "../querying";
import type { RustUseResolution, RustUseSiteFact } from "../querying/source-tree-facts";

import { collectInlineUses } from "./inline-uses";
import type { RustCrateInput, RustCrateUseDependency, RustModule } from "./modules";
import {
  createUseResolutionContext, recordUseLimit, recordUseSite, resolveImportedOrigin, resolveModulePrefix,
  type UseEmissionSink, type UseOutcome,
} from "./use-resolution";
import { buildModNodes, type ModNode, type RawUse } from "./use-tree";

const baseUseSite = (mod: ModNode, u: RawUse, resolution: RustUseResolution): RustUseSiteFact => ({
  column: u.column,
  declarationColumn: u.declarationColumn,
  declarationLine: u.declarationLine,
  endColumn: u.endColumn,
  endLine: u.endLine,
  filePath: mod.filePath,
  inCfgTest: u.inCfgTest || mod.allReachableViaCfgTest,
  kind: u.pub ? "re-export" : "import",
  line: u.line,
  rawPath: u.rawPath,
  resolution,
  specifier: u.specifier,
});

/**
 * Resolves `use` edges and per-leaf `use` site facts across modules, inline `mod`s, `pub`/`pub(crate)` re-exports,
 * own-crate root paths, and Cargo path dependencies.
 */
export const resolveRustUses = (
  modules: readonly RustModule[],
  limits: { readonly file: string; readonly line: number; readonly detail: string }[] = [],
  dependencies: readonly RustCrateUseDependency[] = [],
  crates: readonly RustCrateInput[] = [],
  throwOnRootSuper = false,
  inlineUsePaths = false,
): { readonly edges: readonly ConsumerEdgeFact[]; readonly useSites: readonly RustUseSiteFact[] } => {
  const modNodes = buildModNodes(modules);
  const ctx = createUseResolutionContext(modNodes, dependencies, crates, throwOnRootSuper);

  const checkEnumSuffix = (origin: ModNode, originEnum: string, exportedSym: string, rem: readonly string[], target: ModNode): UseOutcome => {
    const variants = origin.enumVariants.get(originEnum);
    if (variants && rem.length === 2 && (rem[1] === "*" || variants.has(rem[1]!))) {
      return { isModuleTarget: false, itemName: exportedSym, kind: "local", target };
    }
    return { kind: "unresolved", reason: variants ? `${rem.slice(1).join("::")} is not a variant of enum ${originEnum}` : `${rem.join("::")} is not a known module or enum` };
  };

  const checkItemSuffix = (cur: ModNode, rawRem: readonly string[]): UseOutcome => {
    const rem = rawRem.length >= 2 && rawRem.at(-1) === "self" ? rawRem.slice(0, -1) : rawRem;
    if (rem.length === 0) return { isModuleTarget: true, kind: "local", target: cur };
    const sym = rem[0]!;
    if (cur.localDecls.has(sym)) {
      return rem.length === 1 ? { isModuleTarget: false, itemName: sym, kind: "local", target: cur } : checkEnumSuffix(cur, sym, sym, rem, cur);
    }
    if (cur.parent === undefined && ctx.rootMacros.get(cur.id)?.has(sym)) {
      return rem.length === 1 ? { isModuleTarget: false, itemName: sym, kind: "local", target: cur } : { kind: "unresolved" };
    }
    if (cur.importedSymbols.has(sym)) {
      if (rem.length === 1) return { isModuleTarget: false, itemName: sym, kind: "local", target: cur };
      const resolved = resolveImportedOrigin(modNodes, cur, sym);
      if (resolved?.unverified) return { kind: "unverified", moduleId: resolved.origin.id, name: resolved.itemName, target: cur };
      return resolved ? checkEnumSuffix(resolved.origin, resolved.itemName, sym, rem, cur) : { kind: "unresolved" };
    }
    if (cur.reexportedExternalItems.has(sym)) return { isModuleTarget: false, itemName: sym, kind: "local", target: cur };
    if (cur.hasGlobReexport || cur.hasItemMacro) return { kind: "unverified", moduleId: cur.id, name: sym, target: cur };
    return { kind: "unresolved", reason: `${sym} is not a known module or item` };
  };

  const resolveSegments = (mod: ModNode, segs: readonly string[], scopeKey?: string): UseOutcome => {
    const prefix = resolveModulePrefix(ctx, mod, segs, scopeKey);
    if (prefix.kind === "outcome") return prefix.outcome;
    if (prefix.kind === "imported-item") {
      if (prefix.unverified && prefix.rem.length === 1) {
        return { kind: "unverified", moduleId: prefix.target.id, name: prefix.name, target: prefix.target };
      }
      return checkItemSuffix(prefix.target, [prefix.name, ...prefix.rem.slice(1)]);
    }
    return checkItemSuffix(prefix.current, prefix.rem);
  };

  for (let pass = 0; pass < 2; pass += 1) {
    for (const mod of modNodes.values()) for (const u of mod.rawUses) {
      if (u.unparsed) continue;
      const res = resolveSegments(mod, u.segments, u.scopeKey);
      const leaf = u.segments.at(-1);
      const isModule = res.kind === "local" && res.isModuleTarget;
      const localName = u.alias ?? (leaf === "self" && isModule ? u.segments.at(-2) : leaf);
      if (!localName || localName === "*" || localName === "self" || localName === "super") continue;
      if (res.kind === "external") { if (u.pub) mod.reexportedExternalItems.add(localName); continue; }
      if (res.kind !== "local" && res.kind !== "unverified") continue;
      const imports = u.moduleScope ? mod.importedSymbols : (mod.scopedImportedSymbols.get(u.scopeKey) ?? new Map());
      imports.set(localName, {
        isModule, itemName: res.kind === "local" ? (res.itemName ?? localName) : res.name,
        targetId: res.target.id, ...(res.kind === "unverified" ? { unverified: true } : {}),
      });
      if (!u.moduleScope) mod.scopedImportedSymbols.set(u.scopeKey, imports);
      if (u.pub && isModule && u.moduleScope) mod.reexportedModules.set(localName, res.target);
    }
  }

  const sink: UseEmissionSink = { edges: new Map(), limits, seenLimits: new Set(), useSites: new Map() };
  const targetsByDecl = new Map<string, Set<string>>();
  for (const mod of modNodes.values()) for (const u of mod.rawUses) {
    if (u.unparsed) {
      recordUseLimit(sink, mod.filePath, u.declarationLine, `cannot parse use declaration "${u.rawPath}" in ${mod.filePath}`);
      recordUseSite(sink, baseUseSite(mod, u, "unparsed"));
      continue;
    }
    const res = resolveSegments(mod, u.segments, u.scopeKey);
    if (res.kind === "external") {
      const crateName = u.segments[0] === "::" ? u.segments[1] : u.segments[0];
      recordUseSite(sink, { ...baseUseSite(mod, u, "external"), ...(crateName === undefined ? {} : { crateName }) });
      continue;
    }
    if (res.kind === "unresolved") {
      recordUseLimit(sink, mod.filePath, u.declarationLine, `cannot resolve use path "${u.rawPath}" from ${mod.filePath}${res.reason ? ` (${res.reason})` : ""}`);
      recordUseSite(sink, baseUseSite(mod, u, "unresolved"));
      continue;
    }
    const crateName = res.target.crateManifest === undefined ? undefined : ctx.crateByManifest.get(res.target.crateManifest)?.id;
    const targetName = res.kind === "local" ? res.itemName : res.name;
    recordUseSite(sink, {
      ...baseUseSite(mod, u, res.kind),
      ...(crateName === undefined ? {} : { crateName }),
      targetFile: res.target.filePath,
      ...(targetName === undefined ? {} : { targetName }),
    });
    const target = res.target.filePath;
    if (target === mod.filePath) continue;
    const seenInDecl = targetsByDecl.get(u.declKey) ?? new Set<string>();
    targetsByDecl.set(u.declKey, seenInDecl);
    if (seenInDecl.has(target)) continue;
    seenInDecl.add(target);
    const edgeKey = `${mod.id}\0${res.target.id}\0${u.rawPath}`;
    if (!sink.edges.has(edgeKey)) {
      sink.edges.set(edgeKey, {
        column: u.declarationColumn, consumer: mod.filePath, kind: u.pub ? "re-export" : "import",
        line: u.declarationLine, specifier: u.specifier, target, typeOnly: false,
      });
    }
  }
  if (inlineUsePaths) collectInlineUses(ctx, modules, sink);
  return { edges: [...sink.edges.values()], useSites: [...sink.useSites.values()] };
};

export const useEdges = (
  modules: readonly RustModule[],
  limits: { readonly file: string; readonly line: number; readonly detail: string }[] = [],
  dependencies: readonly RustCrateUseDependency[] = [],
  crates: readonly RustCrateInput[] = [],
  throwOnRootSuper = false,
  inlineUsePaths = false,
): readonly ConsumerEdgeFact[] =>
  resolveRustUses(modules, limits, dependencies, crates, throwOnRootSuper, inlineUsePaths).edges;
