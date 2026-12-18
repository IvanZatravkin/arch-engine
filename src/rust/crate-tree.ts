import type { RustParser } from "./syntax";
import { collectCargoTree } from "./crate-tree-cargo";
import { collectRustModules } from "./crate-tree-modules";
import { collectRustUses } from "./crate-tree-uses";
import type { RustCrateTree, RustTreeLimit } from "./crate-tree-types";

export const collectRustCrateTree = (
  files: Readonly<Record<string, string>>,
  inventory: readonly string[],
  parser: RustParser,
): RustCrateTree => {
  const cargo = collectCargoTree(files, inventory);
  const modules = collectRustModules(files, inventory, parser, cargo.files, cargo.roots, cargo.crateInputs);
  const uses = collectRustUses(modules.modNodes, modules.moduleIdByNode, modules.useCfg, cargo.crateInputs, cargo.useDependencies);
  const limits: RustTreeLimit[] = [];
  const seen = new Set<string>();
  for (const limit of [...cargo.limits, ...modules.limits, ...uses.limits]) {
    const key = JSON.stringify(limit);
    if (!seen.has(key)) { seen.add(key); limits.push(limit); }
  }
  return {
    workspaces: cargo.workspaces, crates: cargo.crates, dependencies: cargo.dependencies,
    modules: modules.modules, uses: uses.uses, limits,
  };
};

export type {
  RustCrateTree,
  RustTreeAnchor,
  RustTreeCrate,
  RustTreeDependency,
  RustTreeLimit,
  RustTreeLimitKind,
  RustTreeModule,
  RustTreeUse,
  RustTreeWorkspace,
} from "./crate-tree-types";
