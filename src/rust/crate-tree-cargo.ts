import { loadTomlParser } from "../core/toml";
import { createSnapshot, SnapshotFileSystem } from "../snapshot";
import { buildRustCargoFacts, type RustCrateFact } from "./cargo";
import { join, parseManifest, table, type Manifest, type RustCrateTarget, type RustCrateTargetKind } from "./cargo-manifest";
import type { CargoLimitEntry } from "./cargo-lints";
import type { RustCrateInput, RustCrateUseDependency } from "./modules";
import type { RustTreeCrate, RustTreeDependency, RustTreeLimit, RustTreeRoot, RustTreeWorkspace } from "./crate-tree-types";

const isManifest = (file: string): boolean => file === "Cargo.toml" || file.endsWith("/Cargo.toml");
const targetFolder = (kind: Exclude<RustCrateTargetKind, "lib" | "bin">): string =>
  ({ test: "tests", example: "examples", bench: "benches" })[kind];
const cfgKey = (manifest: string, path: string): string => `${manifest}\0${path}`;

interface CargoTree {
  readonly roots: readonly RustTreeRoot[];
  readonly crates: readonly RustTreeCrate[];
  readonly workspaces: readonly RustTreeWorkspace[];
  readonly dependencies: readonly RustTreeDependency[];
  readonly crateInputs: readonly RustCrateInput[];
  readonly useDependencies: readonly RustCrateUseDependency[];
  readonly limits: readonly RustTreeLimit[];
  readonly files: SnapshotFileSystem;
}

const memberPatterns = (manifest: Manifest): string[] => {
  const workspace = table(manifest.doc.workspace) ? manifest.doc.workspace : {};
  return Array.isArray(workspace.members) ? workspace.members.map(String) : [];
};

const rootTargets = (
  crate: RustCrateFact,
  manifest: Manifest | undefined,
  inventory: ReadonlySet<string>,
): RustTreeRoot[] => {
  if (manifest === undefined || !table(manifest.doc.package)) return [];
  const pkg = manifest.doc.package;
  const dir = crate.directory;
  const all = [...inventory].filter((file) => file.endsWith(".rs") && (dir === "" || file.startsWith(`${dir}/`)));
  const known = new Set(all);
  const candidates: { kind: RustCrateTargetKind; name: string; file: string; id: string }[] = [];
  const seen = new Set<string>();
  const add = (kind: RustCrateTargetKind, name: string, file: string, id = `${crate.id}/${kind}:${name}`): void => {
    if (seen.has(file)) return;
    seen.add(file);
    candidates.push({ kind, name, file, id });
  };
  const lib = table(manifest.doc.lib) ? manifest.doc.lib : {};
  const libPath = typeof lib.path === "string" ? join(dir, lib.path) : join(dir, "src/lib.rs");
  const hasLib = manifest.doc.lib !== false && (known.has(libPath) || typeof lib.path === "string");
  if (hasLib) add("lib", "lib", libPath, crate.id);
  const binTargets = manifest.doc.bin;
  const declaredBins = Array.isArray(binTargets) ? binTargets.filter(table) : [];
  for (const entry of declaredBins) {
    const name = typeof entry.name === "string" ? entry.name : crate.packageName;
    const file = typeof entry.path === "string" ? join(dir, entry.path)
      : name === crate.packageName && known.has(join(dir, "src/main.rs")) ? join(dir, "src/main.rs")
        : known.has(join(dir, `src/bin/${name}.rs`)) ? join(dir, `src/bin/${name}.rs`) : join(dir, `src/bin/${name}/main.rs`);
    const id = !hasLib && declaredBins.length === 1 && file === join(dir, "src/main.rs")
      ? crate.id : `${crate.id}/bin:${name}`;
    add("bin", name, file, id);
  }
  if (pkg.autobins !== false) {
    const main = join(dir, "src/main.rs");
    if (known.has(main)) add("bin", "main", main, hasLib ? `${crate.id}/bin:main` : crate.id);
    for (const file of all) {
      const rel = dir ? file.slice(dir.length + 1) : file;
      const match = /^src\/bin\/([^/]+)(?:\/main)?\.rs$/u.exec(rel);
      if (match) add("bin", match[1]!, file, `${crate.id}/bin:${match[1]!}`);
    }
  }
  for (const kind of ["test", "example", "bench"] as const) {
    const folder = targetFolder(kind);
    const rawTargets = manifest.doc[kind];
    const declared = Array.isArray(rawTargets) ? rawTargets.filter(table) : [];
    for (const entry of declared) {
      const name = typeof entry.name === "string" ? entry.name : "target";
      const direct = join(dir, `${folder}/${name}.rs`);
      const file = typeof entry.path === "string" ? join(dir, entry.path)
        : known.has(direct) ? direct : join(dir, `${folder}/${name}/main.rs`);
      add(kind, name, file);
    }
    const autoKey = ({ test: "autotests", example: "autoexamples", bench: "autobenches" } as const)[kind];
    if (pkg[autoKey] === false) continue;
    for (const file of all) {
      const rel = dir ? file.slice(dir.length + 1) : file;
      const match = new RegExp(`^${folder}/([^/]+)(?:/main)?\\.rs$`, "u").exec(rel);
      if (match) add(kind, match[1]!, file);
    }
  }
  return candidates.map(({ id, kind, name, file }) => {
    const target = kind === "lib" ? "lib" : `${kind}:${name}`;
    return { crate: crate.id, file, id, kind, manifest: crate.manifest, name, target };
  });
};

const mapCargoLimits = (facts: ReturnType<typeof buildRustCargoFacts>, parsedLimits: readonly CargoLimitEntry[]): RustTreeLimit[] => {
  const limits: RustTreeLimit[] = parsedLimits.map((limit) => ({ ...limit, kind: "manifest-unparsed" }));
  for (const limit of facts?.limits ?? []) {
    const kind: RustTreeLimit["kind"] = limit.kind === "parse-error" ? "manifest-unparsed"
      : /member ".*" matches no captured Cargo\.toml/u.test(limit.detail) || limit.detail.includes("member manifest has no [package].name") ? "member-missing"
        : /manifest text was not captured/u.test(limit.detail) || /Cargo\.toml was not captured/u.test(limit.detail) ? "manifest-uncaptured"
          : "unsupported-key";
    limits.push({ file: limit.file, ...(limit.line === undefined ? {} : { line: limit.line }), kind, detail: limit.detail });
  }
  return limits;
};

export const collectCargoTree = (
  files: Readonly<Record<string, string>>,
  inventory: readonly string[],
): CargoTree => {
  const paths = [...new Set([...inventory, ...Object.keys(files)])].sort();
  const uncaptured = paths.filter((file) => files[file] === undefined)
    .map((path) => ({ kind: "file" as const, path, reason: "not-selected" as const }));
  const snapshot = new SnapshotFileSystem(createSnapshot({ files, source: "memory", label: "rust-crate-tree", uncaptured }));
  const facts = buildRustCargoFacts(snapshot);
  const parser = loadTomlParser();
  const parsedLimits: CargoLimitEntry[] = [];
  const manifests = new Map<string, Manifest>();
  if (parser !== undefined) for (const file of paths.filter(isManifest)) {
    const text = files[file];
    if (text !== undefined) {
      const parsed = parseManifest(parser, file, text, parsedLimits);
      if (parsed !== undefined) manifests.set(file, parsed);
    }
  }
  const inventorySet = new Set(paths);
  const workspaces = [...manifests.values()].filter(({ doc }) => table(doc.workspace)).map((manifest) => ({
    manifest: manifest.file, members: memberPatterns(manifest),
  }));
  const extraLimits: RustTreeLimit[] = [];
  for (const manifest of manifests.values()) {
    if (!table(manifest.doc.workspace)) continue;
    for (const key of ["patch", "replace"]) if (manifest.doc[key] !== undefined) {
      const line = manifest.lineOf([key]);
      extraLimits.push({ file: manifest.file, ...(line === undefined ? {} : { line }), kind: "unsupported-key", detail: `[${key}] can redirect dependencies; its effect is not applied` });
    }
  }
  if (parser === undefined) for (const file of paths.filter(isManifest)) if (files[file] !== undefined) {
    extraLimits.push({ file, kind: "manifest-unparsed", detail: "Cargo manifest parser is unavailable" });
  }
  const crateFacts = facts?.crates ?? [];
  const crates = crateFacts.map((crate) => ({
    external: crate.external, id: crate.id, line: crate.line, manifest: crate.manifest, name: crate.packageName,
    ...(crate.workspaceManifest === undefined ? {} : { workspace: crate.workspaceManifest }),
  }));
  const dependencies = (facts?.dependencies ?? []).map((edge) => ({
    from: edge.from, to: edge.to, dependencyKind: edge.kind,
    ...(edge.platform === undefined ? {} : { platform: edge.platform }),
    ...(edge.optional === undefined ? {} : { optional: edge.optional }), anchor: { file: edge.file, line: edge.line },
  }));
  const roots = crateFacts.flatMap((crate) => rootTargets(crate, manifests.get(crate.manifest), inventorySet));
  const rootsByCrate = new Map<string, RustTreeRoot[]>();
  for (const root of roots) rootsByCrate.set(root.manifest, [...(rootsByCrate.get(root.manifest) ?? []), root]);
  const crateInputs: RustCrateInput[] = crateFacts.map((crate) => {
    const targets = rootsByCrate.get(crate.manifest) ?? [];
    const targetFacts: RustCrateTarget[] = targets.map(({ file, kind }) => ({ kind, path: file }));
    return {
      manifest: crate.manifest, id: crate.id, name: crate.packageName, directory: crate.directory,
      ...(crate.libRoot === undefined ? {} : { libRoot: crate.libRoot }),
      targetRoots: targets.map(({ file }) => file), targets: targetFacts, depIdents: crate.depIdents,
    };
  });
  const useDependencies = (facts?.dependencies ?? []).map(({ fromManifest, toManifest, alias }) => ({ fromManifest, toManifest, alias }));
  return {
    crates, crateInputs, dependencies, roots, useDependencies, workspaces, files: snapshot,
    limits: [...mapCargoLimits(facts, parsedLimits), ...extraLimits],
  };
};

export const rootKey = cfgKey;
