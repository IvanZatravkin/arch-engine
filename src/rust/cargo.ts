/** Purpose: Read Cargo workspace and dependency facts from the captured snapshot. */
import { globRegex } from "../core/source-globs";
import { loadTomlParser } from "../core/toml";
import type { SnapshotFileSystem } from "../snapshot";
import { collectCrateLints, collectWorkspaceLints, type CargoLimitEntry, type CargoLintLevel, type CargoLintScope, type RustCargoLintFact } from "./cargo-lints";
import { crateTargets, dirOf, join, parseManifest, table, type DependencyKind, type Manifest, type RustCrateTarget, type RustCrateTargetKind, type Table } from "./cargo-manifest";

export type { CargoLintLevel, CargoLintScope, RustCargoLintFact };
export type { DependencyKind, RustCrateTarget, RustCrateTargetKind };

export interface RustCrateFact {
  readonly id: string;
  readonly manifest: string;
  readonly line: number;
  external: number;
  readonly directory: string;
  readonly libRoot?: string;
  readonly targetRoots: readonly string[];
  readonly targets: readonly RustCrateTarget[];
  readonly depIdents: ReadonlyMap<string, string | null>;
  readonly hasLints: boolean;
  readonly lintsInherited: boolean;
}

export interface RustCrateDependencyFact {
  readonly from: string;
  readonly to: string;
  readonly kind: DependencyKind;
  readonly platform?: string;
  readonly optional?: { readonly features: readonly string[] };
  readonly file: string;
  readonly line: number;
  readonly fromManifest: string;
  readonly toManifest: string;
  readonly alias: string;
}

export interface RustExternalDependencyFact {
  readonly from: string;
  readonly fromManifest: string;
  readonly file: string;
  readonly line: number;
  readonly alias: string;
  readonly packageName: string;
  readonly kind: DependencyKind;
  readonly platform?: string;
  readonly optional?: { readonly features: readonly string[] };
}

export interface RustCargoFacts {
  readonly crates: readonly RustCrateFact[];
  readonly dependencies: readonly RustCrateDependencyFact[];
  readonly externalDependencies: readonly RustExternalDependencyFact[];
  readonly lints: readonly RustCargoLintFact[];
  readonly limits: readonly CargoLimitEntry[];
}

const KINDS: Readonly<Record<string, DependencyKind>> = {
  dependencies: "normal", "dev-dependencies": "dev", dev_dependencies: "dev",
  "build-dependencies": "build", build_dependencies: "build",
};

export const hasCargoParser = (): boolean => loadTomlParser() !== undefined;

const buildGroup = (
  root: Manifest | undefined, members: readonly Manifest[], manifests: ReadonlyMap<string, Manifest>,
  manifestPaths: ReadonlySet<string>, presentFiles: ReadonlySet<string>, limits: CargoLimitEntry[],
): {
  readonly crates: RustCrateFact[];
  readonly dependencies: RustCrateDependencyFact[];
  readonly externalDependencies: RustExternalDependencyFact[];
  readonly lints: RustCargoLintFact[];
} => {
  const crates: RustCrateFact[] = [];
  const dependencies: RustCrateDependencyFact[] = [];
  const externalDependencies: RustExternalDependencyFact[] = [];
  const workspaceLints = collectWorkspaceLints(root, limits);
  const lints: RustCargoLintFact[] = [...workspaceLints.lints];
  const memberByDirectory = new Map<string, { readonly crate: RustCrateFact; readonly depIdents: Map<string, string | null> }>();

  for (const manifest of members) {
    const name = table(manifest.doc.package) ? manifest.doc.package.name : undefined;
    if (typeof name !== "string") {
      limits.push({ file: manifest.file, kind: "not-collected", detail: "member manifest has no [package].name" });
      continue;
    }
    const directory = dirOf(manifest.file);
    const lib = table(manifest.doc.lib) ? manifest.doc.lib : undefined;
    const libRoot = manifest.doc.lib === false ? undefined
      : typeof lib?.path === "string" ? join(directory, lib.path) : join(directory, "src/lib.rs");
    const depIdents = new Map<string, string | null>();
    const { targetRoots, targets } = crateTargets(manifest, directory, name, libRoot, presentFiles);
    const crateLints = collectCrateLints(manifest, name, workspaceLints, limits);
    lints.push(...crateLints.lints);
    const crate: RustCrateFact = {
      depIdents, directory, external: 0, hasLints: crateLints.hasLints, id: name, ...(libRoot === undefined ? {} : { libRoot }),
      line: manifest.lineOf(["package", "name"]) ?? 1, lintsInherited: crateLints.lintsInherited, manifest: manifest.file, targetRoots, targets,
    };
    crates.push(crate);
    memberByDirectory.set(crate.directory, { crate, depIdents });
  }

  const inherited = table(root?.doc.workspace) && table(root.doc.workspace.dependencies) ? root.doc.workspace.dependencies : {};
  for (const { crate, depIdents } of memberByDirectory.values()) {
    const manifest = manifests.get(crate.manifest)!;
    const features = table(manifest.doc.features) ? manifest.doc.features : {};
    const dependencyTables: { path: string[]; kind: DependencyKind; platform?: string; deps: Table }[] = [];
    for (const [key, kind] of Object.entries(KINDS)) if (table(manifest.doc[key])) dependencyTables.push({ path: [key], kind, deps: manifest.doc[key] as Table });
    for (const [platform, target] of Object.entries(table(manifest.doc.target) ? manifest.doc.target : {})) {
      if (!table(target)) continue;
      for (const [key, kind] of Object.entries(KINDS)) if (table(target[key])) dependencyTables.push({ path: ["target", platform, key], kind, platform, deps: target[key] as Table });
    }
    for (const entry of dependencyTables) for (const [alias, raw] of Object.entries(entry.deps)) {
      const spec = table(raw) ? raw : {};
      const source = spec.workspace === true && table(inherited[alias]) ? inherited[alias] as Table : spec;
      const line = manifest.lineOf([...entry.path, alias]) ?? 1;
      const ident = alias.replace(/-/gu, "_");
      if (spec.workspace === true && inherited[alias] === undefined) {
        limits.push({ file: manifest.file, line, kind: "not-collected", detail: `${alias} inherits from [workspace.dependencies], which has no such entry` });
        continue;
      }
      const packageName = String(spec.package ?? source.package ?? alias);
      const enabledBy = Object.entries(features).filter(([, values]) => Array.isArray(values) && values.some((value) =>
        value === alias || value === `dep:${alias}` || String(value).startsWith(`${alias}/`))).map(([feature]) => feature);
      const pathValue = typeof spec.path === "string" ? spec.path : spec.workspace === true && typeof source.path === "string" ? source.path : undefined;
      const base = pathValue !== undefined && spec.path === pathValue ? crate.directory : root ? dirOf(root.file) : crate.directory;
      const target = pathValue === undefined ? undefined : memberByDirectory.get(join(base, pathValue))?.crate;
      if (target === undefined) {
        const targetManifest = pathValue === undefined ? undefined : join(join(base, pathValue), "Cargo.toml");
        if (targetManifest !== undefined && manifestPaths.has(targetManifest) && !manifests.has(targetManifest)) {
          limits.push({ file: manifest.file, line, kind: "not-collected", detail: `${alias} path dependency manifest ${targetManifest} is present but was not collected` });
        } else {
          depIdents.set(ident, null);
          crate.external += 1;
          externalDependencies.push({
            alias: ident, file: manifest.file, from: crate.id, fromManifest: manifest.file, kind: entry.kind, line,
            ...(spec.optional === true ? { optional: { features: enabledBy } } : {}), packageName,
            ...(entry.platform === undefined ? {} : { platform: entry.platform }),
          });
        }
        continue;
      }
      if (packageName !== target.id) {
        limits.push({ file: manifest.file, line, kind: "not-collected", detail: `${alias} path dependency names ${packageName}, but resolves to ${target.id}` });
        continue;
      }
      depIdents.set(ident, target.id);
      dependencies.push({ from: crate.id, to: target.id, kind: entry.kind, ...(entry.platform === undefined ? {} : { platform: entry.platform }),
        ...(spec.optional === true ? { optional: { features: enabledBy } } : {}), file: manifest.file, line,
        fromManifest: manifest.file, toManifest: target.manifest, alias: ident });
    }
  }
  return { crates, dependencies, externalDependencies, lints };
};

/** Missing parser is reported separately so Rust source facts can still be collected. */
export const buildRustCargoFacts = (files: SnapshotFileSystem): RustCargoFacts | undefined => {
  const parser = loadTomlParser();
  if (parser === undefined) return undefined;
  const limits: CargoLimitEntry[] = [];
  const allFiles = files.listFiles();
  const presentFiles = new Set(allFiles);
  const isCargoToml = (file: string): boolean => file === "Cargo.toml" || file.endsWith("/Cargo.toml");
  const paths = allFiles.filter(isCargoToml);
  const manifestPaths = new Set(paths);
  const manifests = new Map<string, Manifest>();
  const uncapturedManifests = new Set<string>();
  for (const file of paths) {
    const text = files.text(file);
    if (text !== undefined) {
      const manifest = parseManifest(parser, file, text, limits);
      if (manifest !== undefined) manifests.set(file, manifest);
    } else {
      uncapturedManifests.add(file);
      limits.push({ file, kind: "not-collected", detail: "Cargo manifest text was not captured in the snapshot" });
    }
  }
  for (const limit of files.provenance.limits) {
    if (limit.kind !== "directory" && isCargoToml(limit.path) && !uncapturedManifests.has(limit.path)) {
      uncapturedManifests.add(limit.path);
      limits.push({ file: limit.path, kind: "not-collected", detail: `Cargo manifest was not captured (${limit.reason})` });
    }
  }

  const workspaceRoots = [...manifests.values()].filter(({ doc }) => table(doc.workspace));
  const workspaceDirectories = new Set(workspaceRoots.map(({ file }) => dirOf(file)));

  if (workspaceRoots.length > 0) {
    const built = workspaceRoots.map((root) => {
      const workspace = table(root.doc.workspace) ? root.doc.workspace : {};
      const patterns = Array.isArray(workspace.members) ? workspace.members.map(String) : [];
      const excludes = Array.isArray(workspace.exclude) ? workspace.exclude.map((entry) => globRegex(join(dirOf(root.file), String(entry)))) : [];
      const memberFiles = new Set<string>();
      if (table(root.doc.package)) memberFiles.add(root.file);
      for (const pattern of patterns) {
        const memberDir = join(dirOf(root.file), pattern);
        const matcher = globRegex(memberDir ? `${memberDir}/Cargo.toml` : "Cargo.toml");
        const hits = paths.filter((file) => {
          if (workspaceDirectories.has(dirOf(file)) && file !== root.file) return false;
          const directory = dirOf(file);
          return matcher.test(file) && !excludes.some((exclude) => exclude.test(directory) || exclude.test(`${directory}/entry`));
        });
        if (hits.length === 0) limits.push({ file: root.file, line: root.lineOf(["workspace", "members"]), kind: "not-collected", detail: `member "${pattern}" matches no captured Cargo.toml` });
        for (const hit of hits) memberFiles.add(hit);
      }
      return { root, ...buildGroup(root, [...memberFiles].flatMap((file) => manifests.get(file) ?? []), manifests, manifestPaths, presentFiles, limits) };
    });
    const primary = built.sort((left, right) => right.crates.length - left.crates.length ||
      left.root.file.split("/").length - right.root.file.split("/").length || left.root.file.localeCompare(right.root.file))[0]!;
    return { crates: primary.crates, dependencies: primary.dependencies, externalDependencies: primary.externalDependencies, lints: primary.lints, limits };
  }

  const standalone = [...manifests.values()].filter(({ doc }) => table(doc.package));
  const group = buildGroup(undefined, standalone, manifests, manifestPaths, presentFiles, limits);
  return { crates: group.crates, dependencies: group.dependencies, externalDependencies: group.externalDependencies, lints: group.lints, limits };
};
