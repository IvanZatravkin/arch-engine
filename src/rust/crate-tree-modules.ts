import type { QueryContext, SourceModuleInput } from "../querying";
import { loadRustModules, type RustCrateInput, type RustModule } from "./modules";
import { buildModNodes, type ModNode } from "./use-tree";
import { attrPath, cachedRustParser, itemsOf, positionOf, type RustParser, type RustSyntaxNode } from "./syntax";
import { dirOf, join } from "./cargo-manifest";
import { rootKey } from "./crate-tree-cargo";
import type { RustTreeAnchor, RustTreeLimit, RustTreeModule, RustTreeRoot } from "./crate-tree-types";

export interface RustModuleCollection {
  readonly modules: readonly RustTreeModule[];
  readonly modNodes: ReadonlyMap<string, ModNode>;
  readonly moduleIdByNode: ReadonlyMap<string, string>;
  readonly useCfg: ReadonlyMap<string, string>;
  readonly limits: readonly RustTreeLimit[];
}

const idAt = (root: RustTreeRoot, path: readonly string[]): string => path.length ? `${root.id}::${path.join("::")}` : root.id;
const cfgValue = (attributes: readonly string[]): string | undefined => {
  const values = attributes.filter((attribute) => ["cfg", "cfg_attr"].includes(attrPath(attribute)))
    .map((attribute) => attribute.trim().slice(2, -1).trim());
  return values.length ? values.join(" && ") : undefined;
};
const combineCfg = (outer: string | undefined, inner: string | undefined): string | undefined =>
  [outer, inner].filter((value): value is string => value !== undefined && value !== "").join(" && ") || undefined;
const pathAttribute = (attributes: readonly string[]): string | undefined =>
  attributes.map((value) => /^#\[\s*path\s*=\s*"([^"]*)"\s*\]$/u.exec(value)?.[1]).find((value) => value !== undefined);
const isFileMacro = (name: string): boolean => name === "include" || (name.startsWith("include_") && name !== "include_str" && name !== "include_bytes");
const macroOf = (node: RustSyntaxNode): RustSyntaxNode | undefined => node.type === "macro_invocation" ? node
  : node.type === "expression_statement" && node.namedChildren[0]?.type === "macro_invocation" ? node.namedChildren[0] : undefined;

const firstError = (node: RustSyntaxNode): RustSyntaxNode | undefined => {
  if (node.type === "ERROR") return node;
  for (const child of node.namedChildren) if (child.hasError) {
    const found = firstError(child);
    if (found !== undefined) return found;
  }
  return node.hasError ? node : undefined;
};

export const collectRustModules = (
  files: Readonly<Record<string, string>>,
  inventory: readonly string[],
  parser: RustParser,
  snapshot: QueryContext["files"],
  roots: readonly RustTreeRoot[],
  crateInputs: readonly RustCrateInput[],
): RustModuleCollection => {
  const sourceModules: SourceModuleInput[] = Object.keys(files).filter((file) => file.endsWith(".rs")).sort()
    .map((filePath) => ({ filePath, kind: "production" }));
  const context: QueryContext = {
    files: snapshot, layers: [], session: undefined, rootDirectory: snapshot.root,
    sourceModules, sourceRoots: [],
  };
  const targetByKey = new Map(roots.map((root) => [rootKey(root.manifest, root.file), root]));
  const limits: RustTreeLimit[] = [];
  const seenLimits = new Set<string>();
  const addLimit = (limit: RustTreeLimit): void => {
    const key = JSON.stringify(limit);
    if (!seenLimits.has(key)) { seenLimits.add(key); limits.push(limit); }
  };
  const rawLimits: { file: string; detail: string; targetFile?: string; kind?: "parse" | "module" | "module-path" }[] = [];
  const cached = cachedRustParser(parser);
  try {
  const cargoLoaded = loadRustModules(context, cached, crateInputs,
    (file, detail, targetFile, kind) => rawLimits.push({ file, detail, ...(targetFile === undefined ? {} : { targetFile }), kind }));
  const modulesByRoot = new Map<string, RustModule[]>();
  for (const module of cargoLoaded) {
    const key = rootKey(module.crateManifest ?? "", module.rootId);
    if (!targetByKey.has(key)) continue;
    modulesByRoot.set(key, [...(modulesByRoot.get(key) ?? []), module]);
  }
  const inventorySet = new Set([...inventory, ...Object.keys(files)]);
  for (const root of roots) if (files[root.file] === undefined) {
    const uncaptured = inventorySet.has(root.file);
    addLimit({ file: root.file, kind: uncaptured ? "rust-uncaptured" : "module-missing", detail: uncaptured
      ? "Rust target source text was not captured" : `Rust target root ${root.file} is missing from the source inventory` });
  }
  for (const limit of rawLimits) {
    if (limit.kind === "module" && limit.detail.includes("not reachable from any crate root")) {
      addLimit({ file: limit.file, kind: "unreachable-file", detail: limit.detail });
    } else if (limit.kind === "parse" || limit.detail.includes("did not parse cleanly")) {
      addLimit({ file: limit.file, kind: "rust-parse-error", detail: limit.detail });
    }
  }
  const output = new Map<string, RustTreeModule>();
  const fileModuleIds = new Map<string, string>();
  const useCfg = new Map<string, string>();
  const ambiguous = new Map<string, { readonly path: string; readonly detail: string; readonly parent: readonly string[]; readonly name: string }[]>();
  const mark = (root: RustTreeRoot, file: string, parent: readonly string[], name: string, line: number, detail: string): void => {
    const key = rootKey(root.manifest, root.file);
    const path = [...parent, name];
    ambiguous.set(key, [...(ambiguous.get(key) ?? []), { path: path.join("::"), detail, parent, name }]);
    addLimit({ file, line, kind: "unsupported-module", detail });
  };
  const cfgAbsent = new Map<string, { readonly parent: readonly string[]; readonly name: string; readonly reason: string }[]>();
  const uncapturedFile = (file: string): boolean => inventorySet.has(file) && files[file] === undefined;
  const modulePath = (module: RustModule): string[] => (module.modulePath ?? "crate").split("::").slice(1);
  const scanNestedUses = (node: RustSyntaxNode, moduleId: string, moduleCfg: string | undefined): void => {
    for (const item of itemsOf(node)) {
      if (item.node.type === "mod_item") continue;
      const cfg = combineCfg(moduleCfg, cfgValue(item.attributes));
      if (item.node.type === "use_declaration") {
        const pos = positionOf(item.node);
        if (cfg !== undefined) useCfg.set(`${moduleId}\0${pos.line}\0${pos.column}`, cfg);
      } else scanNestedUses(item.node, moduleId, cfg);
    }
  };
  const scanFile = (root: RustTreeRoot, module: RustModule, path: readonly string[], inheritedCfg: string | undefined,
    anchor: RustTreeAnchor, active: ReadonlySet<string>): void => {
    const id = idAt(root, path);
    const fileKey = `${module.rootId}\0${module.filePath}`;
    if (active.has(fileKey)) return;
    const nextActive = new Set(active).add(fileKey);
    fileModuleIds.set(fileKey, id);
    output.set(id, {
      id, crate: root.crate, target: root.target, path, kind: module.isCrateRoot ? "root" : "file",
      ...(module.isCrateRoot ? {} : { parent: idAt(root, path.slice(0, -1)) }),
      file: module.filePath, ...(inheritedCfg === undefined ? {} : { cfg: inheritedCfg }),
      anchor,
    });
    const error = firstError(module.tree);
    if (error !== undefined) addLimit({ file: module.filePath, line: positionOf(error).line, kind: "rust-parse-error", detail: "tree-sitter-rust reported parse errors; some facts in this file may be missing" });
    const baseDirectory = module.isCrateRoot || module.filePath.endsWith("/mod.rs")
      ? dirOf(module.filePath) : module.filePath.slice(0, -".rs".length);
    const visit = (block: RustSyntaxNode, parentId: string, parentPath: readonly string[], searchDir: string, inlineDepth: number, parentCfg: string | undefined): void => {
      for (const { attributes, node } of itemsOf(block)) {
        const ownCfg = cfgValue(attributes);
        const effectiveCfg = combineCfg(parentCfg, ownCfg);
        if (node.type === "mod_item") {
          const name = node.childForFieldName("name")?.text;
          if (!name) continue;
          const pos = positionOf(node);
          if (ownCfg !== undefined) addLimit({ file: module.filePath, line: pos.line, kind: "cfg-module", detail: `#[${ownCfg}] on mod ${name}; cfg conditions are not evaluated` });
          const body = node.childForFieldName("body");
          const pathValue = pathAttribute(attributes);
          const childPath = [...parentPath, name];
          const childId = idAt(root, childPath);
          if (body !== null) {
            output.set(childId, { id: childId, crate: root.crate, target: root.target, path: childPath,
              kind: "inline", parent: parentId, file: module.filePath,
              ...(effectiveCfg === undefined ? {} : { cfg: effectiveCfg }), anchor: { file: module.filePath, line: pos.line } });
            const nextDir = pathValue !== undefined
              ? join(inlineDepth === 0 ? dirOf(module.filePath) : searchDir, pathValue)
              : join(searchDir, name);
            visit(body, childId, childPath, nextDir, inlineDepth + 1, effectiveCfg);
            continue;
          }
          const pathBase = pathValue !== undefined && inlineDepth === 0 ? dirOf(module.filePath) : searchDir;
          const candidates = pathValue === undefined
            ? [join(searchDir, `${name}.rs`), join(searchDir, `${name}/mod.rs`)] : [join(pathBase, pathValue)];
          const detailBase = `mod ${name} in ${module.filePath}`;
          if (pathValue === undefined && candidates.every((candidate) => inventorySet.has(candidate))) {
            mark(root, module.filePath, parentPath, name, pos.line,
              `ambiguous ${detailBase}: both ${candidates.join(" and ")} exist`);
            continue;
          }
          const target = module.submoduleTargets[`${pos.line}:${pos.column}`] ?? candidates.find((candidate) => files[candidate] !== undefined);
          if (target === undefined) {
            if (ownCfg !== undefined) {
              const key = rootKey(root.manifest, root.file);
              cfgAbsent.set(key, [...(cfgAbsent.get(key) ?? []), { parent: parentPath, name, reason: `cfg-module: #[${ownCfg}] on mod ${name}` }]);
            }
            if (candidates.some(uncapturedFile)) {
              for (const candidate of candidates.filter(uncapturedFile)) addLimit({ file: candidate, line: pos.line, kind: "rust-uncaptured", detail: "Rust module source text was not captured" });
            } else if (ownCfg === undefined) {
              addLimit({ file: module.filePath, line: pos.line, kind: "module-missing", detail: `${detailBase} has no source file (${candidates.join(" or ")})` });
            }
            continue;
          }
          const childModule = (modulesByRoot.get(rootKey(root.manifest, root.file)) ?? []).find((entry) => entry.filePath === target);
          if (childModule === undefined) {
            addLimit({ file: target, line: pos.line, kind: "rust-uncaptured", detail: "Rust module source text was not captured" });
            continue;
          }
          const nextPath = [...parentPath, name];
          const nextId = idAt(root, nextPath);
          output.set(nextId, { id: nextId, crate: root.crate, target: root.target, path: nextPath, kind: "file",
            parent: parentId, file: target, ...(effectiveCfg === undefined ? {} : { cfg: effectiveCfg }),
            anchor: { file: module.filePath, line: pos.line } });
          scanFile(root, childModule, nextPath, effectiveCfg, { file: module.filePath, line: pos.line }, nextActive);
          continue;
        }
        const macro = macroOf(node);
        if (macro !== undefined) {
          const name = (macro.childForFieldName("macro")?.text ?? "").split("::").at(-1) ?? "";
          const tokens = macro.namedChildren.find(({ type }) => type === "token_tree")?.text ?? "";
          const line = positionOf(macro).line;
          if (isFileMacro(name)) {
            const compact = tokens.replace(/\s+/gu, " ").trim();
            const shown = compact.length > 80 ? `${compact.slice(0, 77)}...` : compact;
            addLimit({ file: module.filePath, line, kind: "macro-module", detail: `${name}!${shown} may include mod or use items; file-including macros are not expanded` });
          } else if (name !== "compile_error" && /\b(?:pub(?:\([^)]*\))?\s+)?(?:mod|use)\s+[A-Za-z_]/u.test(tokens)) {
            addLimit({ file: module.filePath, line, kind: "macro-module", detail: "macro invocation may generate mod or use items; macros are not expanded" });
          }
        }
        if (node.type === "use_declaration") {
          const pos = positionOf(node);
          if (effectiveCfg !== undefined) useCfg.set(`${parentId}\0${pos.line}\0${pos.column}`, effectiveCfg);
        } else scanNestedUses(node, parentId, effectiveCfg);
      }
    };
    visit(module.tree, id, path, baseDirectory, 0, inheritedCfg);
  };
  for (const root of roots) {
    const key = rootKey(root.manifest, root.file);
    const rootModule = (modulesByRoot.get(key) ?? []).find(({ isCrateRoot }) => isCrateRoot);
    if (rootModule !== undefined) scanFile(root, rootModule, [], undefined, { file: root.file, line: 1 }, new Set());
  }
  const rustModules = cargoLoaded.filter((module) => {
    const key = rootKey(module.crateManifest ?? "", module.rootId);
    if (!targetByKey.has(key)) return false;
    const path = modulePath(module).join("::");
    return !(ambiguous.get(key) ?? []).some((entry) => path === entry.path || path.startsWith(`${entry.path}::`));
  }).map((module) => {
    const key = rootKey(module.crateManifest ?? "", module.rootId);
    const blocked = (ambiguous.get(key) ?? []).find((entry) => modulePath(module).join("::") === entry.parent.join("::"));
    if (blocked === undefined) return module;
    return { ...module, unmodelledChildren: new Map(module.unmodelledChildren).set(blocked.name, `unsupported-module: ${blocked.detail}`) };
  });
  const modNodes = buildModNodes(rustModules, { includeCalls: false });
  const moduleIdByNode = new Map<string, string>();
  for (const [key, id] of fileModuleIds) moduleIdByNode.set(key, id);
  const mapInline = (mod: ModNode, parentId: string): void => {
    moduleIdByNode.set(mod.id, parentId);
    for (const child of mod.children.values()) if (child.filePath === mod.filePath) {
      mapInline(child, `${parentId}::${child.id.split("::").at(-1)!}`);
    }
  };
  for (const [key, rootId] of fileModuleIds) {
    const node = modNodes.get(key);
    if (node !== undefined) mapInline(node, rootId);
  }
  const unmodelled = [...ambiguous].map(([key, entries]) =>
    [key, entries.map(({ parent, name, detail }) => ({ parent, name, reason: `unsupported-module: ${detail}` }))] as const);
  for (const [key, entries] of [...unmodelled, ...cfgAbsent]) {
    const [, rootFile] = key.split("\0");
    const node = modNodes.get(`${rootFile}\0${rootFile}`);
    for (const entry of entries) {
      let parent = node;
      for (const segment of entry.parent) parent = parent?.children.get(segment);
      parent?.unmodelledChildren.set(entry.name, entry.reason);
    }
  }
  return { modules: [...output.values()], modNodes, moduleIdByNode, useCfg, limits };
  } finally {
    cached.dispose();
  }
};
