/** Purpose: Collect opt-in site:use facts and cross-file edges for inline qualified Rust paths. */
import type { RustUseResolution, RustUseSiteFact } from "../querying/source-tree-facts";

import type { RustCrateInput } from "./modules";
import { isPositiveCfgTest, itemsOf, type RustSyntaxNode } from "./syntax";
import {
  crateIdent, resolveImportedOrigin, resolveModulePrefix, recordUseLimit, recordUseSite,
  type UseEmissionSink, type UseOutcome, type UseResolutionContext,
} from "./use-resolution";
import { formatUsePath, hasInnerCfgTest, spanOfNode, type ModNode } from "./use-tree";

const SKIP_NODES = new Set(["use_declaration", "attribute_item", "inner_attribute_item", "token_tree"]);
const PATH_NODES = new Set(["scoped_identifier", "scoped_type_identifier", "generic_type", "generic_type_with_turbofish"]);
const LEAF_PATH_NODES = new Set(["identifier", "type_identifier", "crate", "self", "super"]);

interface ExtractedPath {
  readonly segments: readonly string[];
  readonly typeArgNodes: readonly RustSyntaxNode[];
}

const extractInlinePath = (node: RustSyntaxNode): ExtractedPath | undefined => {
  if (LEAF_PATH_NODES.has(node.type)) return { segments: [node.text], typeArgNodes: [] };
  if (node.type === "generic_type" || node.type === "generic_type_with_turbofish") {
    const typeNode = node.childForFieldName("type");
    if (typeNode === null) return undefined;
    const base = extractInlinePath(typeNode);
    if (base === undefined) return undefined;
    const argsNode = node.childForFieldName("type_arguments");
    return {
      segments: base.segments,
      typeArgNodes: argsNode === null ? base.typeArgNodes : [...base.typeArgNodes, argsNode],
    };
  }
  if (node.type === "scoped_identifier" || node.type === "scoped_type_identifier") {
    const pathNode = node.childForFieldName("path");
    const nameNode = node.childForFieldName("name");
    if (nameNode === null) return undefined;
    if (pathNode === null) return { segments: ["::", nameNode.text], typeArgNodes: [] };
    const base = extractInlinePath(pathNode);
    if (base === undefined) return undefined;
    return { segments: [...base.segments, nameNode.text], typeArgNodes: base.typeArgNodes };
  }
  return undefined;
};

const checkInlineItemSuffix = (ctx: UseResolutionContext, cur: ModNode, rem: readonly string[]): UseOutcome => {
  if (rem.length === 0) return { isModuleTarget: true, kind: "local", target: cur };
  const sym = rem[0]!;
  if (cur.localDecls.has(sym)) return { isModuleTarget: false, itemName: sym, kind: "local", target: cur };
  if (cur.parent === undefined && ctx.rootMacros.get(cur.id)?.has(sym)) {
    return { isModuleTarget: false, itemName: sym, kind: "local", target: cur };
  }
  if (cur.importedSymbols.has(sym)) {
    if (rem.length === 1) {
      const imp = cur.importedSymbols.get(sym)!;
      return imp.unverified
        ? { kind: "unverified", moduleId: cur.id, name: sym, target: cur }
        : { isModuleTarget: false, itemName: sym, kind: "local", target: cur };
    }
    const resolved = resolveImportedOrigin(ctx.modNodes, cur, sym);
    if (resolved?.unverified) return { kind: "unverified", moduleId: resolved.origin.id, name: resolved.itemName, target: cur };
    return resolved ? { isModuleTarget: false, itemName: sym, kind: "local", target: cur } : { kind: "unresolved" };
  }
  if (cur.reexportedExternalItems.has(sym)) return { isModuleTarget: false, itemName: sym, kind: "local", target: cur };
  if (cur.hasGlobReexport || cur.hasItemMacro) return { kind: "unverified", moduleId: cur.id, name: sym, target: cur };
  return { kind: "unresolved", reason: `${sym} is not a known module or item` };
};

const resolveInlineSegments = (ctx: UseResolutionContext, mod: ModNode, segs: readonly string[]): UseOutcome => {
  const prefix = resolveModulePrefix(ctx, mod, segs);
  if (prefix.kind === "outcome") return prefix.outcome;
  if (prefix.kind === "imported-item") {
    return checkInlineItemSuffix(ctx, prefix.target, [prefix.name, ...prefix.rem.slice(1)]);
  }
  return checkInlineItemSuffix(ctx, prefix.current, prefix.rem);
};

const isQualifiedRoot = (
  segments: readonly string[],
  mod: ModNode,
  crate: RustCrateInput | undefined,
  workspaceCrateIdents: ReadonlySet<string>,
  ctx: UseResolutionContext,
): boolean => {
  const leadingRoot = segments[0] === "::";
  const clean = leadingRoot ? segments.slice(1) : segments;
  if (clean.length < 2) return false;
  const first = clean[0]!;
  if (!leadingRoot && (first === "crate" || first === "super" || first === "self")) return true;
  if (workspaceCrateIdents.has(first)) return true;
  if (crate?.depIdents?.has(first)) return true;
  return mod.crateManifest !== undefined &&
    ctx.dependencies.some(({ fromManifest, alias }) => fromManifest === mod.crateManifest && alias === first);
};

const inlineSiteFact = (
  mod: ModNode,
  targetPath: string,
  span: ReturnType<typeof spanOfNode>,
  inCfgTest: boolean,
  resolution: RustUseResolution,
  extra: Partial<Pick<RustUseSiteFact, "crateName" | "targetFile" | "targetName">> = {},
): RustUseSiteFact => ({
  column: span.column,
  declarationColumn: span.column,
  declarationLine: span.line,
  endColumn: span.endColumn,
  endLine: span.endLine,
  filePath: mod.filePath,
  inCfgTest,
  inlinePath: true,
  kind: "import",
  line: span.line,
  rawPath: targetPath,
  resolution,
  specifier: targetPath,
  ...extra,
});

/** Collect inline `crate::`, `super::`, `self::`, and crate-qualified paths across all loaded modules. */
export const collectInlineUses = (
  ctx: UseResolutionContext,
  rootModules: readonly { readonly tree: RustSyntaxNode; readonly rootId: string; readonly filePath: string }[],
  sink: UseEmissionSink,
): void => {
  const workspaceCrateIdents = new Set(ctx.crates.map(({ id, name }) => crateIdent(name ?? id)));

  const visitModule = (mod: ModNode, tree: RustSyntaxNode): void => {
    const crate = mod.crateManifest ? ctx.crateByManifest.get(mod.crateManifest) : undefined;
    const seen = new Set<string>();

    const emitPath = (currentMod: ModNode, node: RustSyntaxNode, segments: readonly string[], localCfgTest: boolean): void => {
      if (!isQualifiedRoot(segments, currentMod, crate, workspaceCrateIdents, ctx)) return;
      const targetPath = formatUsePath(segments);
      const effectiveCfgTest = localCfgTest || currentMod.allReachableViaCfgTest;
      const span = spanOfNode(node);
      const dedupKey = `${targetPath}\0${effectiveCfgTest}\0${span.line}`;
      if (seen.has(dedupKey)) return;
      seen.add(dedupKey);

      const res = resolveInlineSegments(ctx, currentMod, segments);
      if (res.kind === "external") {
        const crateName = segments[0] === "::" ? segments[1] : segments[0];
        recordUseSite(sink, inlineSiteFact(currentMod, targetPath, span, effectiveCfgTest, "external",
          crateName === undefined ? {} : { crateName }));
        return;
      }
      if (res.kind === "unresolved") {
        recordUseLimit(sink, currentMod.filePath, span.line,
          `cannot resolve use path "${targetPath}" from ${currentMod.filePath}${res.reason ? ` (${res.reason})` : ""}`);
        recordUseSite(sink, inlineSiteFact(currentMod, targetPath, span, effectiveCfgTest, "unresolved"));
        return;
      }
      const targetCrate = res.target.crateManifest === undefined ? undefined : ctx.crateByManifest.get(res.target.crateManifest)?.id;
      const targetName = res.kind === "local" ? res.itemName : res.name;
      recordUseSite(sink, inlineSiteFact(currentMod, targetPath, span, effectiveCfgTest, res.kind, {
        ...(targetCrate === undefined ? {} : { crateName: targetCrate }),
        targetFile: res.target.filePath,
        ...(targetName === undefined ? {} : { targetName }),
      }));
      const target = res.target.filePath;
      if (target === currentMod.filePath) return;
      const edgeKey = `${currentMod.id}\0${res.target.id}\0${targetPath}\0${span.line}`;
      if (!sink.edges.has(edgeKey)) {
        sink.edges.set(edgeKey, {
          column: span.column, consumer: currentMod.filePath, kind: "import",
          line: span.line, specifier: targetPath, target, typeOnly: false,
        });
      }
    };

    const walk = (node: RustSyntaxNode, currentMod: ModNode, localCfgTest: boolean): void => {
      if (SKIP_NODES.has(node.type)) return;
      if (PATH_NODES.has(node.type)) {
        const extracted = extractInlinePath(node);
        if (extracted !== undefined) {
          emitPath(currentMod, node, extracted.segments, localCfgTest);
          for (const typeArgs of extracted.typeArgNodes) walk(typeArgs, currentMod, localCfgTest);
          return;
        }
      }
      const containerCfgTest = localCfgTest || hasInnerCfgTest(node);
      for (const { attributes, node: child } of itemsOf(node)) {
        const childCfgTest = containerCfgTest || attributes.some(isPositiveCfgTest);
        if (child.type === "mod_item") {
          const name = child.childForFieldName("name")?.text;
          const body = child.childForFieldName("body");
          if (body !== null) {
            const nextMod = name ? (currentMod.children.get(name) ?? currentMod) : currentMod;
            walk(body, nextMod, childCfgTest);
          }
          continue;
        }
        walk(child, currentMod, childCfgTest);
      }
    };

    walk(tree, mod, false);
  };

  for (const loaded of rootModules) {
    const mod = ctx.modNodes.get(`${loaded.rootId}\0${loaded.filePath}`);
    if (mod !== undefined) visitModule(mod, loaded.tree);
  }
};
