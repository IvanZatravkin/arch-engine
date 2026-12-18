/** Purpose: Group captured package manifests by Cargo workspace ownership. */
import { globRegex } from "../core/source-globs";
import type { CargoLimitEntry } from "./cargo-lints";
import { dirOf, join, table, type Manifest } from "./cargo-manifest";

export interface CargoCrateGroup {
  readonly root: Manifest | undefined;
  readonly members: readonly Manifest[];
}

const hasPackage = (manifest: Manifest): boolean => table(manifest.doc.package);

/** Workspace membership is local to each root; unclaimed package manifests are standalone crates. */
export const discoverCargoCrateGroups = (
  workspaceRoots: readonly Manifest[],
  manifests: ReadonlyMap<string, Manifest>,
  manifestPaths: ReadonlySet<string>,
  limits: CargoLimitEntry[],
): readonly CargoCrateGroup[] => {
  const roots = [...workspaceRoots].sort((left, right) => left.file.localeCompare(right.file));
  const workspaceDirectories = new Set(roots.map(({ file }) => dirOf(file)));
  const claimed = new Set<string>();
  const excluded = new Set<string>();
  const groups: CargoCrateGroup[] = [];

  for (const root of roots) {
    const workspace = table(root.doc.workspace) ? root.doc.workspace : {};
    const patterns = Array.isArray(workspace.members) ? workspace.members.map(String) : [];
    const excludes = Array.isArray(workspace.exclude)
      ? workspace.exclude.map((entry) => globRegex(join(dirOf(root.file), String(entry))))
      : [];
    const excludedFromRoot = new Set([...manifestPaths].filter((file) => {
      const directory = dirOf(file);
      return excludes.some((exclude) => exclude.test(directory) || exclude.test(`${directory}/entry`));
    }));
    for (const file of excludedFromRoot) excluded.add(file);
    const memberFiles = new Set<string>();
    if (hasPackage(root)) {
      memberFiles.add(root.file);
      claimed.add(root.file);
    }

    for (const pattern of patterns) {
      const memberDir = join(dirOf(root.file), pattern);
      const matcher = globRegex(memberDir ? `${memberDir}/Cargo.toml` : "Cargo.toml");
      const hits = [...manifestPaths].filter((file) => {
        if (file !== root.file && workspaceDirectories.has(dirOf(file))) return false;
        return matcher.test(file) && !excludedFromRoot.has(file);
      });
      if (hits.length === 0) {
        limits.push({ file: root.file, line: root.lineOf(["workspace", "members"]), kind: "not-collected", detail: `member "${pattern}" matches no captured Cargo.toml` });
      }
      for (const file of hits) {
        if (claimed.has(file)) continue;
        claimed.add(file);
        memberFiles.add(file);
      }
    }

    groups.push({ root, members: [...memberFiles].flatMap((file) => {
      const manifest = manifests.get(file);
      return manifest === undefined ? [] : [manifest];
    }) });
  }

  for (const manifest of manifests.values()) {
    if (hasPackage(manifest) && !claimed.has(manifest.file) && !excluded.has(manifest.file)) {
      groups.push({ root: undefined, members: [manifest] });
    }
  }
  return groups;
};
