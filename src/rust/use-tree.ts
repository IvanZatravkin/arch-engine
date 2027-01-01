/** Purpose: Collect per-module Rust declarations, inline `mod` trees, and expanded `use` leaves for fixpoint resolution. */
import { attrPath, isPositiveCfgTest, itemsOf, positionOf, type RustSyntaxNode } from "./syntax";
import type { RustModule } from "./modules";
import { collectRawCallPaths, type RustRawCallPath } from "./call-paths";

export interface RawUse {
  readonly segments: readonly string[];
  readonly alias?: string;
  readonly isWildcard: boolean;
  readonly pub: boolean;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
  readonly declarationLine: number;
  readonly declarationColumn: number;
  readonly inCfgTest: boolean;
  readonly unparsed?: boolean;
  readonly rawPath: string;
  readonly specifier: string;
  readonly declKey: string;
  readonly scopeKey: string;
  readonly moduleScope: boolean;
}

export interface ImportedSymbol {
  readonly targetId: string;
  readonly isModule: boolean;
  readonly itemName?: string;
  readonly unverified?: boolean;
}

export interface ModNode {
  readonly id: string;
  readonly filePath: string;
  readonly rootId: string;
  readonly allReachableViaCfgTest: boolean;
  readonly parent: ModNode | undefined;
  readonly crateManifest: string | undefined;
  readonly children: Map<string, ModNode>;
  readonly unmodelledChildren: Map<string, string>;
  readonly localDecls: Set<string>;
  readonly localTypes: Set<string>;
  readonly enumVariants: Map<string, Set<string>>;
  hasGlobReexport: boolean;
  hasItemMacro: boolean;
  readonly rawUses: RawUse[];
  readonly rawCalls: RustRawCallPath[];
  readonly importedSymbols: Map<string, ImportedSymbol>;
  readonly scopedImportedSymbols: Map<string, Map<string, ImportedSymbol>>;
  readonly reexportedModules: Map<string, ModNode>;
  readonly reexportedExternalItems: Set<string>;
  readonly exportedMacros: Set<string>;
}

const DECL_NODE_TYPES = new Set([
  "struct_item", "enum_item", "union_item", "type_item", "trait_item",
  "function_item", "const_item", "static_item", "macro_definition",
]);
const isPubVis = (node: RustSyntaxNode): boolean => node.namedChildren.some(({ type }) => type === "visibility_modifier");
const isFileIncludingMacro = (ident: string): boolean =>
  ident === "include" || (ident.startsWith("include_") && ident !== "include_str" && ident !== "include_bytes");

export const spanOfNode = (node: RustSyntaxNode) => ({
  ...positionOf(node),
  endColumn: (node.endPosition?.column ?? node.startPosition.column) + 1,
  endLine: (node.endPosition?.row ?? node.startPosition.row) + 1,
});

export const hasInnerCfgTest = (node: RustSyntaxNode): boolean =>
  node.namedChildren.some((child) => child.type === "inner_attribute_item" && isPositiveCfgTest(child.text));

interface UseLeaf {
  readonly segments: readonly string[];
  readonly alias?: string;
  readonly isWildcard: boolean;
  readonly spanNode: RustSyntaxNode;
}

const expandUseTree = (node: RustSyntaxNode, prefix: readonly string[] = []): readonly UseLeaf[] => {
  switch (node.type) {
    case "identifier": case "crate": case "self": case "super":
      return [{ isWildcard: false, segments: [...prefix, node.text], spanNode: node }];
    case "scoped_identifier": {
      const pathNode = node.childForFieldName("path");
      const nameNode = node.childForFieldName("name");
      if (nameNode === null) return [];
      if (pathNode === null) return [{ isWildcard: false, segments: [...prefix, "::", nameNode.text], spanNode: nameNode }];
      return expandUseTree(pathNode, prefix).map((base) => ({ isWildcard: false, segments: [...base.segments, nameNode.text], spanNode: nameNode }));
    }
    case "use_as_clause": {
      const pathNode = node.childForFieldName("path");
      const alias = node.childForFieldName("alias")?.text;
      return pathNode === null ? [] : expandUseTree(pathNode, prefix).map((leaf) => ({ ...leaf, ...(alias ? { alias } : {}) }));
    }
    case "use_wildcard": {
      const child = node.namedChildren[0];
      const starNode = node.children.filter(({ text }) => text === "*").at(-1) ?? node;
      return child === undefined
        ? [{ isWildcard: true, segments: [...prefix, "*"], spanNode: starNode }]
        : expandUseTree(child, prefix).map((base) => ({ isWildcard: true, segments: [...base.segments, "*"], spanNode: starNode }));
    }
    case "scoped_use_list": {
      const pathNode = node.childForFieldName("path");
      const listNode = node.childForFieldName("list");
      if (listNode === null) return [];
      const bases = pathNode === null ? [{ isWildcard: false, segments: prefix }] : expandUseTree(pathNode, prefix);
      return bases.flatMap((base) => expandUseTree(listNode, base.segments));
    }
    case "use_list": return node.namedChildren.flatMap((child) => expandUseTree(child, prefix));
    default: return [];
  }
};

export const formatUsePath = (segments: readonly string[]): string =>
  segments[0] === "::" ? `::${segments.slice(1).join("::")}` : segments.join("::");

const formatSpecifier = (segments: readonly string[], isWildcard: boolean): string =>
  isWildcard && segments.at(-1) === "*" ? formatUsePath(segments.slice(0, -1)) : formatUsePath(segments);

const collectDeclsAndUses = (
  block: RustSyntaxNode,
  mod: ModNode,
  inModuleScope = true,
  scopeKey = mod.id,
  inCfgTest = false,
  onModuleItem?: (child: RustSyntaxNode, itemCfgTest: boolean) => void,
): void => {
  const blockCfgTest = inCfgTest || hasInnerCfgTest(block);
  for (const { attributes, node: child } of itemsOf(block)) {
    const itemCfgTest = blockCfgTest || attributes.some(isPositiveCfgTest);
    if (inModuleScope) onModuleItem?.(child, itemCfgTest);
    if (child.type === "mod_item") continue;
    if (child.type === "macro_definition" && attributes.some((attr) => attrPath(attr) === "macro_export")) {
      const macroName = child.childForFieldName("name")?.text;
      if (macroName) mod.exportedMacros.add(macroName);
    }
    if (inModuleScope && DECL_NODE_TYPES.has(child.type)) {
      const name = child.childForFieldName("name")?.text;
      if (name) {
        mod.localDecls.add(name);
        if (["struct_item", "enum_item", "union_item", "type_item", "trait_item"].includes(child.type)) mod.localTypes.add(name);
        if (child.type === "enum_item") {
          const variants = new Set<string>();
          for (const variant of child.childForFieldName("body")?.namedChildren ?? []) {
            if (variant.type !== "enum_variant") continue;
            const variantName = variant.childForFieldName("name")?.text;
            if (variantName) variants.add(variantName);
          }
          mod.enumVariants.set(name, variants);
        }
      }
    }
    if (child.type === "use_declaration") {
      const argument = child.childForFieldName("argument");
      const pub = isPubVis(child);
      const { column: declarationColumn, line: declarationLine } = positionOf(child);
      const declKey = `${mod.filePath}:${declarationLine}:${declarationColumn}`;
      const leaves = child.hasError || argument === null
        ? []
        : expandUseTree(argument).filter((leaf) => leaf.segments.length > 0);
      if (child.hasError || argument === null || leaves.length === 0) {
        mod.rawUses.push({
          ...spanOfNode(child), declarationColumn, declarationLine, declKey, inCfgTest: itemCfgTest,
          isWildcard: false, moduleScope: inModuleScope, pub, rawPath: child.text, scopeKey,
          segments: [], specifier: child.text, unparsed: true,
        });
        continue;
      }
      for (const leaf of leaves) {
        if (pub && leaf.isWildcard) mod.hasGlobReexport = true;
        mod.rawUses.push({
          ...(leaf.alias ? { alias: leaf.alias } : {}), ...spanOfNode(leaf.spanNode),
          declarationColumn, declarationLine, declKey, inCfgTest: itemCfgTest,
          isWildcard: leaf.isWildcard, moduleScope: inModuleScope, pub, scopeKey,
          rawPath: formatUsePath(leaf.segments), segments: leaf.segments, specifier: formatSpecifier(leaf.segments, leaf.isWildcard),
        });
      }
      continue;
    }
    collectDeclsAndUses(
      child,
      mod,
      false,
      child.type === "block" ? `${scopeKey}:${child.startPosition.row}:${child.startPosition.column}` : scopeKey,
      itemCfgTest,
    );
  }
};

const visitModuleBlock = (block: RustSyntaxNode, cur: ModNode, modNodes: Map<string, ModNode>, includeCalls: boolean, inCfgTest = false): void => {
  const visitModuleItem = (child: RustSyntaxNode, itemCfgTest: boolean): void => {
    const macroNode = child.type === "macro_invocation" ? child
      : child.type === "expression_statement" && child.namedChildren[0]?.type === "macro_invocation" ? child.namedChildren[0] : undefined;
    if (macroNode !== undefined) {
      const macroIdent = (macroNode.childForFieldName("macro")?.text ?? "").split("::").at(-1) ?? "";
      const tokens = macroNode.namedChildren.find(({ type }) => type === "token_tree")?.text ?? "";
      if (!isFileIncludingMacro(macroIdent) && macroIdent !== "compile_error") {
        cur.hasItemMacro = true;
        for (const match of tokens.matchAll(/\b(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)/gu)) {
          cur.unmodelledChildren.set(match[1]!, `macro-module at ${cur.filePath}:${macroNode.startPosition.row + 1}`);
        }
      }
      return;
    }
    if (child.type !== "mod_item") return;
    const name = child.childForFieldName("name")?.text;
    const body = child.childForFieldName("body");
    if (!name || body === null) return;
    const inlineNode: ModNode = {
      allReachableViaCfgTest: cur.allReachableViaCfgTest,
      children: new Map(), crateManifest: cur.crateManifest, enumVariants: new Map(), exportedMacros: new Set(), filePath: cur.filePath,
      hasGlobReexport: false, hasItemMacro: false, id: `${cur.id}::${name}`, importedSymbols: new Map(),
      scopedImportedSymbols: new Map(),
      localDecls: new Set(), localTypes: new Set(), parent: cur, rawCalls: [], rawUses: [], reexportedExternalItems: new Set(),
      reexportedModules: new Map(), rootId: cur.rootId, unmodelledChildren: new Map(),
    };
    cur.children.set(name, inlineNode);
    modNodes.set(inlineNode.id, inlineNode);
    visitModuleBlock(body, inlineNode, modNodes, includeCalls, itemCfgTest);
  };
  collectDeclsAndUses(block, cur, true, cur.id, inCfgTest, visitModuleItem);
  if (includeCalls) cur.rawCalls.push(...collectRawCallPaths(block, cur.filePath, cur.id));
};

export const buildModNodes = (modules: readonly RustModule[], options: { readonly includeCalls?: boolean } = {}): Map<string, ModNode> => {
  const modNodes = new Map<string, ModNode>();
  const keyOf = (module: RustModule): string => `${module.rootId}\0${module.filePath}`;
  const inlineModuleKeys = new Set(modules.flatMap(({ inlineChildren }) => inlineChildren.map(({ child }) => keyOf(child))));
  const { includeCalls = true } = options;
  for (const module of modules) {
    modNodes.set(keyOf(module), {
      allReachableViaCfgTest: module.allReachableViaCfgTest,
      children: new Map(), crateManifest: module.crateManifest, enumVariants: new Map(), exportedMacros: new Set(), filePath: module.filePath,
      hasGlobReexport: false, hasItemMacro: false, id: keyOf(module), importedSymbols: new Map(),
      scopedImportedSymbols: new Map(),
      localDecls: new Set(), localTypes: new Set(), parent: undefined, rawCalls: [], rawUses: [], reexportedExternalItems: new Set(),
      reexportedModules: new Map(), rootId: `${module.rootId}\0${module.rootId}`, unmodelledChildren: new Map(module.unmodelledChildren),
    });
  }
  for (const module of modules) {
    const node = modNodes.get(keyOf(module))!;
    // Inline children point to their containing file here; inlineChildren below supplies the actual parent node.
    if (module.parent !== undefined && !inlineModuleKeys.has(keyOf(module))) {
      (node as { parent: ModNode | undefined }).parent = modNodes.get(keyOf(module.parent));
    }
    for (const [name, child] of module.children) {
      const childNode = modNodes.get(keyOf(child));
      if (childNode !== undefined) node.children.set(name, childNode);
    }
    visitModuleBlock(module.tree, node, modNodes, includeCalls);
    for (const { child, inline, name } of module.inlineChildren) {
      const childNode = modNodes.get(keyOf(child));
      let owner: ModNode | undefined = node;
      for (const segment of inline) owner = owner?.children.get(segment);
      if (owner !== undefined && childNode !== undefined) {
        owner.children.set(name, childNode);
        (childNode as { parent: ModNode | undefined }).parent = owner;
      }
    }
  }
  return modNodes;
};
