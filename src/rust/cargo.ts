/** Purpose: Read Cargo workspace and dependency facts from the captured snapshot. */
import { loadTomlParser } from "../core/toml";
import type { SnapshotFileSystem } from "../snapshot";
import {
  collectCrateLints, collectWorkspaceLints, type CargoLimitEntry, type CargoLintLevel, type CargoLintScope,
  type RustCargoLintFact, type WorkspaceLintTable,
} from "./cargo-lints";
import { crateTargets, dirOf, join, parseManifest, table, type DependencyKind, type Manifest, type RustCrateTarget, type RustCrateTargetKind, type Table } from "./cargo-manifest";
import { discoverCargoCrateGroups, type CargoCrateGroup } from "./cargo-workspaces";

export type { CargoLintLevel, CargoLintScope, RustCargoLintFact };
export type { DependencyKind, RustCrateTarget, RustCrateTargetKind };

export interface RustCrateFact {
  readonly id: string;
  /** Bare `[package].name`, even when `id` is compound to disambiguate packages. */
  readonly packageName: string;
  readonly manifest: string;
  /** The workspace manifest that owns this package, when it belongs to a workspace. */
  readonly workspaceManifest?: string;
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

interface CrateCandidate {
  readonly manifest: Manifest;
  readonly packageName: string;
  readonly workspaceRoot: Manifest | undefined;
  readonly workspaceLints: WorkspaceLintTable;
}

interface PreparedCrate extends CrateCandidate {
  readonly crate: RustCrateFact;
  readonly depIdents: Map<string, string | null>;
}

const prepareCrates = (
  groups: readonly CargoCrateGroup[],
  presentFiles: ReadonlySet<string>,
  limits: CargoLimitEntry[],
): { readonly crates: PreparedCrate[]; readonly lints: RustCargoLintFact[] } => {
  const candidates: CrateCandidate[] = [];
  const lints: RustCargoLintFact[] = [];
  for (const group of groups) {
    const workspaceLints = collectWorkspaceLints(group.root, limits);
    lints.push(...workspaceLints.lints);
    for (const manifest of group.members) {
      const name = table(manifest.doc.package) ? manifest.doc.package.name : undefined;
      if (typeof name !== "string") {
        limits.push({ file: manifest.file, kind: "not-collected", detail: "member manifest has no [package].name" });
        continue;
      }
      candidates.push({ manifest, packageName: name, workspaceRoot: group.root, workspaceLints });
    }
  }

  const nameCounts = new Map<string, number>();
  for (const { packageName } of candidates) nameCounts.set(packageName, (nameCounts.get(packageName) ?? 0) + 1);
  const crates = candidates.map(({ manifest, packageName, workspaceRoot, workspaceLints }): PreparedCrate => {
    const directory = dirOf(manifest.file);
    const id = nameCounts.get(packageName)! > 1 ? `${packageName}@${directory || "."}` : packageName;
    const lib = table(manifest.doc.lib) ? manifest.doc.lib : undefined;
    const libRoot = manifest.doc.lib === false ? undefined
      : typeof lib?.path === "string" ? join(directory, lib.path) : join(directory, "src/lib.rs");
    const depIdents = new Map<string, string | null>();
    const { targetRoots, targets } = crateTargets(manifest, directory, packageName, libRoot, presentFiles);
    const crateLints = collectCrateLints(manifest, id, workspaceLints, limits);
    lints.push(...crateLints.lints);
    return {
      crate: {
        depIdents, directory, external: 0, hasLints: crateLints.hasLints, id, packageName,
        ...(libRoot === undefined ? {} : { libRoot }),
        line: manifest.lineOf(["package", "name"]) ?? 1, lintsInherited: crateLints.lintsInherited,
        manifest: manifest.file, ...(workspaceRoot === undefined ? {} : { workspaceManifest: workspaceRoot.file }),
        targetRoots, targets,
      },
      depIdents, manifest, packageName, workspaceLints, workspaceRoot,
    };
  });
  return { crates, lints };
};

const resolveDependencies = (
  crates: readonly PreparedCrate[],
  manifests: ReadonlyMap<string, Manifest>,
  manifestPaths: ReadonlySet<string>,
  limits: CargoLimitEntry[],
): { readonly dependencies: RustCrateDependencyFact[]; readonly externalDependencies: RustExternalDependencyFact[] } => {
  const dependencies: RustCrateDependencyFact[] = [];
  const externalDependencies: RustExternalDependencyFact[] = [];
  const crateByDirectory = new Map(crates.map(({ crate }) => [crate.directory, crate]));

  for (const prepared of crates) {
    const { crate, depIdents, manifest } = prepared;
    const workspace = table(prepared.workspaceRoot?.doc.workspace) ? prepared.workspaceRoot.doc.workspace : {};
    const inherited = table(workspace.dependencies) ? workspace.dependencies : {};
    const features = table(manifest.doc.features) ? manifest.doc.features : {};
    const dependencyTables: { path: string[]; kind: DependencyKind; platform?: string; deps: Table }[] = [];
    for (const [key, kind] of Object.entries(KINDS)) {
      if (table(manifest.doc[key])) dependencyTables.push({ path: [key], kind, deps: manifest.doc[key] as Table });
    }
    for (const [platform, target] of Object.entries(table(manifest.doc.target) ? manifest.doc.target : {})) {
      if (!table(target)) continue;
      for (const [key, kind] of Object.entries(KINDS)) {
        if (table(target[key])) dependencyTables.push({ path: ["target", platform, key], kind, platform, deps: target[key] as Table });
      }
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
      const dependencyName = String(spec.package ?? source.package ?? alias);
      const enabledBy = Object.entries(features).filter(([, values]) => Array.isArray(values) && values.some((value) =>
        value === alias || value === `dep:${alias}` || String(value).startsWith(`${alias}/`))).map(([feature]) => feature);
      const pathValue = typeof spec.path === "string" ? spec.path : spec.workspace === true && typeof source.path === "string" ? source.path : undefined;
      const base = spec.path === pathValue ? crate.directory : prepared.workspaceRoot ? dirOf(prepared.workspaceRoot.file) : crate.directory;
      const target = pathValue === undefined ? undefined : crateByDirectory.get(join(base, pathValue));
      if (target === undefined) {
        const targetManifest = pathValue === undefined ? undefined : join(join(base, pathValue), "Cargo.toml");
        if (targetManifest !== undefined && manifestPaths.has(targetManifest) && !manifests.has(targetManifest)) {
          limits.push({ file: manifest.file, line, kind: "not-collected", detail: `${alias} path dependency manifest ${targetManifest} is present but was not collected` });
        } else {
          depIdents.set(ident, null);
          crate.external += 1;
          externalDependencies.push({
            alias: ident, file: manifest.file, from: crate.id, fromManifest: manifest.file, kind: entry.kind, line,
            ...(spec.optional === true ? { optional: { features: enabledBy } } : {}), packageName: dependencyName,
            ...(entry.platform === undefined ? {} : { platform: entry.platform }),
          });
        }
        continue;
      }
      if (dependencyName !== target.packageName) {
        limits.push({ file: manifest.file, line, kind: "not-collected", detail: `${alias} path dependency names ${dependencyName}, but resolves to ${target.id}` });
        continue;
      }
      depIdents.set(ident, target.id);
      dependencies.push({ from: crate.id, to: target.id, kind: entry.kind, ...(entry.platform === undefined ? {} : { platform: entry.platform }),
        ...(spec.optional === true ? { optional: { features: enabledBy } } : {}), file: manifest.file, line,
        fromManifest: manifest.file, toManifest: target.manifest, alias: ident });
    }
  }
  return { dependencies, externalDependencies };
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
      manifestPaths.add(limit.path);
      limits.push({ file: limit.path, kind: "not-collected", detail: `Cargo manifest was not captured (${limit.reason})` });
    }
  }

  const workspaceRoots = [...manifests.values()].filter(({ doc }) => table(doc.workspace));
  const groups = discoverCargoCrateGroups(workspaceRoots, manifests, manifestPaths, limits);
  const prepared = prepareCrates(groups, presentFiles, limits);
  const resolved = resolveDependencies(prepared.crates, manifests, manifestPaths, limits);
  return {
    crates: prepared.crates.map(({ crate }) => crate),
    dependencies: resolved.dependencies,
    externalDependencies: resolved.externalDependencies,
    lints: prepared.lints,
    limits,
  };
};
