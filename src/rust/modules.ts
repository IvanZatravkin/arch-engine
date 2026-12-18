/** Purpose: Build the Rust module tree from `mod` declarations and resolve `use` paths to module files. */
import path from "node:path";

import { diagnosticError, type QueryContext, type SourceModuleInput, type SourceModuleKind } from "../querying";
import type { RustCrateRootKind } from "../querying/source-tree-facts";

import type { RustCrateTarget } from "./cargo";
import { isReadableManifest } from "./cargo-manifest";
import { resolveModulePaths, type ModulePathEdge } from "./module-paths";
import { isPositiveCfgTest, itemsOf, parseRust, positionOf, type RustParser, type RustSyntaxNode } from "./syntax";

export { resolveRustUses, useEdges } from "./uses";

/**
 * One module of one crate: its syntax tree, parent and the modules it declares with `mod x;`. A file several crates
 * share, such as `tests/support/mod.rs` under two integration tests, is one module per crate.
 */
export interface RustModule extends SourceModuleInput {
  readonly children: Map<string, RustModule>;
  readonly inlineChildren: readonly { readonly inline: readonly string[]; readonly name: string; readonly child: RustModule }[];
  readonly unmodelledChildren: Map<string, string>;
  readonly parent: RustModule | undefined;
  readonly tree: RustSyntaxNode;
  readonly crateManifest?: string;
  readonly rootId: string;
  readonly isCrateRoot: boolean;
  readonly crateRootKind?: RustCrateRootKind;
  readonly allReachableViaCfgTest: boolean;
  readonly submoduleTargets: Readonly<Record<string, string>>;
  readonly modulePath?: string;
}

export interface RustCrateInput {
  readonly manifest: string;
  readonly id: string;
  /** Bare Cargo package name used in Rust crate paths. */
  readonly name?: string;
  readonly directory: string;
  readonly libRoot?: string;
  readonly targetRoots: readonly string[];
  readonly targets?: readonly RustCrateTarget[];
  readonly depIdents?: ReadonlyMap<string, string | null>;
}

export interface RustCrateUseDependency {
  readonly fromManifest: string;
  readonly toManifest: string;
  readonly alias: string;
}

/**
 * Cargo's crate-root convention: `src/lib.rs`, `src/main.rs`, the files directly in `src/bin` and each
 * `src/bin/<name>/main.rs`, plus the files directly in a package-level `tests`, `benches` or `examples` directory.
 * A `tests` directory under `src/` is an ordinary module directory.
 */
const crateRootFile =
  /(?:^|\/)src\/(?:lib\.rs|main\.rs|bin\/[^/]+\.rs|bin\/[^/]+\/main\.rs)$|^(?!.*(?:^|\/)src\/)(?:.*\/)?(?:tests|benches|examples)\/[^/]+\.rs$/u;

const pathAttribute = /^#\[\s*path\s*=\s*"([^"]*)"\s*\]$/u;
const isCargoManifest = (file: string): boolean => file === "Cargo.toml" || file.endsWith("/Cargo.toml");

const ancestorCargoManifest = (filePath: string, manifests: ReadonlySet<string>): string | undefined => {
  for (let directory = path.posix.dirname(filePath); directory !== "."; directory = path.posix.dirname(directory)) {
    const manifest = `${directory}/Cargo.toml`;
    if (manifests.has(manifest)) return manifest;
  }
  return manifests.has("Cargo.toml") ? "Cargo.toml" : undefined;
};

const hasRootCfgTest = (node: RustSyntaxNode): boolean =>
  node.namedChildren.some((child) => child.type === "inner_attribute_item" && isPositiveCfgTest(child.text));

interface DeclaredModule {
  readonly name: string;
  readonly inline: readonly { readonly name: string; readonly path: string | undefined }[];
  readonly path: string | undefined;
  readonly line: number;
  readonly column: number;
  readonly inCfgTest: boolean;
}

const declaredModules = (
  parent: RustSyntaxNode,
  inline: readonly { readonly name: string; readonly path: string | undefined }[],
  parentCfgTest = false,
): readonly DeclaredModule[] => {
  const containerCfgTest = parentCfgTest || hasRootCfgTest(parent);
  return itemsOf(parent).flatMap(({ attributes, node }) => {
    if (node.type !== "mod_item") return [];
    const name = node.childForFieldName("name")?.text ?? "";
    const body = node.childForFieldName("body");
    const modCfgTest = containerCfgTest || attributes.some(isPositiveCfgTest);
    const pathAttr = attributes.map((text) => pathAttribute.exec(text)?.[1]).find((value) => value !== undefined);
    if (body !== null) return declaredModules(body, [...inline, { name, path: pathAttr }], modCfgTest);
    return [{ ...positionOf(node), inCfgTest: modCfgTest, inline, name, path: pathAttr }];
  });
};

const crateForRoot = (crates: readonly RustCrateInput[], crateRoot: string): RustCrateInput | undefined =>
  crates.filter(({ directory, libRoot, targetRoots, targets }) =>
    libRoot === crateRoot ||
    targetRoots.includes(crateRoot) ||
    (targets?.some(({ path: targetPath }) => targetPath === crateRoot) ?? false) ||
    crateRoot.startsWith(directory ? `${directory}/` : ""))
    .sort((left, right) => right.directory.length - left.directory.length)[0];

const crateRootKindOf = (filePath: string, crate: RustCrateInput | undefined): RustCrateRootKind | undefined => {
  const targetKind = crate?.targets?.find(({ path: targetPath }) => targetPath === filePath)?.kind;
  if (targetKind !== undefined) return targetKind;
  if (crate?.libRoot === filePath) return "lib";
  const rel = crate !== undefined && crate.directory !== "" && filePath.startsWith(`${crate.directory}/`)
    ? filePath.slice(crate.directory.length + 1)
    : filePath;
  if (rel === "src/lib.rs" || rel.endsWith("/src/lib.rs")) return "lib";
  if (/(?:^|\/)src\/(?:main\.rs|bin\/)/u.test(rel)) return "bin";
  if (!/(?:^|\/)src\//u.test(rel)) {
    if (rel.startsWith("tests/") || /\/tests\//u.test(rel)) return "test";
    if (rel.startsWith("benches/") || /\/benches\//u.test(rel)) return "bench";
    if (rel.startsWith("examples/") || /\/examples\//u.test(rel)) return "example";
  }
  return undefined;
};

const refinedKindOf = (
  baseKind: SourceModuleKind,
  allReachableViaCfgTest: boolean,
  reachingRootKinds: readonly (RustCrateRootKind | undefined)[],
): SourceModuleKind => {
  if (baseKind !== "production") return baseKind;
  if (allReachableViaCfgTest || (reachingRootKinds.length > 0 && reachingRootKinds.every((k) => k === "test" || k === "bench"))) return "test";
  if (reachingRootKinds.length > 0 && reachingRootKinds.every((k) => k === "example")) return "example";
  return "production";
};

/**
 * Loads the module tree of every crate root in the source population, as one list in path order (the order TypeScript
 * facts use). `#[path = "…"]` on a top-level `mod x;` is followed relative to the declaring file's directory, and a
 * module declared twice in one crate, as `#[cfg]` alternatives do, is loaded once. Without `reportLimit`, an unresolved
 * `mod x;` or a population file no crate root reaches throws; with it, the affected file is reported and collection continues.
 */
export const loadRustModules = (
  context: QueryContext,
  parser: RustParser,
  crates: readonly RustCrateInput[] = [],
  reportLimit?: (file: string, detail: string, targetFile?: string, kind?: "parse" | "module" | "module-path") => void,
): readonly RustModule[] => {
  const population = new Map(context.sourceModules.map((input) => [input.filePath, input]));
  const trees = new Map<string, RustSyntaxNode>();
  const modules = new Map<string, RustModule>();
  const modEdges = new Map<string, { readonly toKey: string; readonly inCfgTest: boolean; readonly suffix: string }[]>();
  const load = (input: SourceModuleInput, parent: RustModule | undefined, crateRoot: string): RustModule | undefined => {
    const { filePath } = input;
    const key = `${crateRoot}\n${filePath}`;
    const loaded = modules.get(key);
    if (loaded !== undefined) return loaded;
    let tree: RustSyntaxNode;
    try {
      tree = trees.get(filePath) ?? parseRust(parser, context, filePath);
    } catch (error) {
      if (reportLimit === undefined) throw error;
      reportLimit(filePath, error instanceof Error ? error.message : String(error), undefined, "module");
      return undefined;
    }
    trees.set(filePath, tree);
    const crate = crateForRoot(crates, crateRoot);
    const crateManifest = crate?.manifest;
    const isCrateRoot = parent === undefined;
    const crateRootKind = isCrateRoot ? crateRootKindOf(filePath, crate) : undefined;
    const inlineChildren: { inline: readonly string[]; name: string; child: RustModule }[] = [];
    const submoduleTargets: Record<string, string> = {};
    const module: RustModule = {
      ...input, ...(crateManifest === undefined ? {} : { crateManifest }),
      ...(crateRootKind === undefined ? {} : { crateRootKind }),
      allReachableViaCfgTest: true, children: new Map(), inlineChildren, isCrateRoot, parent,
      rootId: crateRoot, submoduleTargets, tree, unmodelledChildren: new Map(),
    };
    modules.set(key, module);
    const edgesForMod: { readonly toKey: string; readonly inCfgTest: boolean; readonly suffix: string }[] = [];
    modEdges.set(key, edgesForMod);
    const directory = parent === undefined || path.posix.basename(filePath) === "mod.rs"
      ? path.posix.dirname(filePath)
      : filePath.slice(0, -".rs".length);
    for (const declared of declaredModules(module.tree, [])) {
      const inlineNames = declared.inline.map(({ name }) => name);
      const base = declared.inline.reduce((dir, seg, idx) =>
        path.posix.join(idx === 0 && seg.path !== undefined ? path.posix.dirname(filePath) : dir, seg.path ?? seg.name), directory);
      const pathBase = declared.inline.length === 0 ? path.posix.dirname(filePath) : base;
      const candidates = declared.path === undefined
        ? [path.posix.join(base, `${declared.name}.rs`), path.posix.join(base, declared.name, "mod.rs")]
        : [path.posix.join(pathBase, declared.path)];
      const child = candidates.map((candidate) => population.get(candidate)).find((found) => found !== undefined);
      if (child === undefined) {
        const error = diagnosticError(
          `\`mod ${declared.name};\` in ${filePath} resolves to none of ${candidates.join(", ")} in the source population.`,
          "Every module declaration must resolve to a source file, or its uses and tests would be missing from the facts.",
          "Add the file, widen the selected source globs to include it, or remove the declaration.",
        );
        if (reportLimit === undefined) throw error;
        reportLimit(filePath, error.message, candidates[0], "module");
        if (inlineNames.length === 0) module.unmodelledChildren.set(declared.name, error.message);
        continue;
      }
      const loadedChild = load(child, module, crateRoot);
      if (loadedChild !== undefined) {
        submoduleTargets[`${declared.line}:${declared.column}`] = loadedChild.filePath;
        edgesForMod.push({ inCfgTest: declared.inCfgTest, suffix: [...inlineNames, declared.name].join("::"), toKey: `${crateRoot}\n${loadedChild.filePath}` });
        if (inlineNames.length === 0) module.children.set(declared.name, loadedChild);
        else inlineChildren.push({ child: loadedChild, inline: inlineNames, name: declared.name });
      }
    }
    return module;
  };
  for (const input of context.sourceModules) {
    const owned = crates.length === 0 || crateForRoot(crates, input.filePath) !== undefined;
    const explicit = crates.some(({ libRoot, targetRoots, targets }) =>
      libRoot === input.filePath || targetRoots.includes(input.filePath) || (targets?.some(({ path: targetPath }) => targetPath === input.filePath) ?? false));
    if (owned && (crateRootFile.test(input.filePath) || explicit)) load(input, undefined, input.filePath);
  }
  const missingRoots = new Set(crates.flatMap(({ targetRoots, targets }) => [
    ...targetRoots,
    ...(targets ?? []).filter(({ kind, path: file }) => kind !== "lib" || context.files.fileExists(path.resolve(context.rootDirectory, file))).map(({ path: file }) => file),
  ]).filter((file) => !population.has(file)));
  for (const file of missingRoots) reportLimit?.(file, `Rust target root ${file} is outside the selected source population.`, file, "module-path");
  const visited = new Set<string>();
  const reachingRootKindsByFile = new Map<string, (RustCrateRootKind | undefined)[]>();
  const queue: string[] = [];
  for (const [key, mod] of modules) {
    if (!mod.isCrateRoot || hasRootCfgTest(mod.tree)) continue;
    visited.add(key);
    reachingRootKindsByFile.set(mod.filePath, [...(reachingRootKindsByFile.get(mod.filePath) ?? []), mod.crateRootKind]);
    queue.push(key);
  }
  for (let head = 0; head < queue.length; head += 1) {
    const curKey = queue[head]!;
    for (const edge of modEdges.get(curKey) ?? []) {
      if (edge.inCfgTest || visited.has(edge.toKey)) continue;
      const target = modules.get(edge.toKey);
      if (target === undefined || hasRootCfgTest(target.tree)) continue;
      visited.add(edge.toKey);
      const rootKind = modules.get(`${target.rootId}\n${target.rootId}`)?.crateRootKind;
      reachingRootKindsByFile.set(target.filePath, [...(reachingRootKindsByFile.get(target.filePath) ?? []), rootKind]);
      queue.push(edge.toKey);
    }
  }
  const nonCfgReachedFiles = new Set([...visited].map((key) => modules.get(key)!.filePath));
  for (const [key, mod] of modules) {
    const mutable = mod as { allReachableViaCfgTest: boolean; kind: SourceModuleKind };
    mutable.allReachableViaCfgTest = !visited.has(key);
    mutable.kind = refinedKindOf(mod.kind, !nonCfgReachedFiles.has(mod.filePath), reachingRootKindsByFile.get(mod.filePath) ?? []);
  }
  const pathEdges: ModulePathEdge[] = [...modEdges].flatMap(([from, edges]) => edges.map(({ suffix, toKey }) => ({ from, suffix, to: toKey })));
  const pathResult = resolveModulePaths([...modules].map(([key, module]) => ({
    isCrateRoot: module.isCrateRoot, key, recovered: module.tree.hasError,
  })), pathEdges);
  const byFilePaths = new Map<string, Set<string>>();
  const byFileUncertainty = new Map<string, Set<string>>();
  for (const [key, module] of modules) {
    const path = pathResult.paths.get(key);
    if (path !== undefined) byFilePaths.set(module.filePath, new Set([...(byFilePaths.get(module.filePath) ?? []), path]));
    const reason = pathResult.uncertain.get(key);
    if (reason !== undefined) byFileUncertainty.set(module.filePath, new Set([...(byFileUncertainty.get(module.filePath) ?? []), reason]));
  }
  const finalized = [...modules.values()].map((module) => {
    const paths = byFilePaths.get(module.filePath) ?? new Set<string>();
    const reasons = byFileUncertainty.get(module.filePath);
    if (paths.size === 1 && reasons === undefined) return { ...module, modulePath: [...paths][0] };
    if (paths.size > 1) {
      const detail = `Rust module ${module.filePath} has conflicting authored paths: ${[...paths].sort().join(", ")}.`;
      reportLimit?.(module.filePath, detail, undefined, "module-path");
      return module;
    }
    if (reasons !== undefined) {
      reportLimit?.(module.filePath, `Rust module path for ${module.filePath} is incomplete: ${[...reasons].join("; ")}.`, undefined, "module-path");
    }
    return module;
  });
  const claimed = new Set(finalized.map(({ filePath }) => filePath));
  const orphans = context.sourceModules.filter(({ filePath }) => !claimed.has(filePath));
  const cargoManifests = new Set([
    ...context.files.listFiles(),
    ...context.files.provenance.limits.filter(({ kind }) => kind !== "directory").map(({ path: file }) => file),
  ].filter(isCargoManifest));
  if (orphans.length > 0) {
    for (const { filePath } of orphans) {
      const manifest = ancestorCargoManifest(filePath, cargoManifests);
      const unreadableManifest = manifest !== undefined && !isReadableManifest(context.files, manifest) ? `; ${manifest} would own it but could not be read` : "";
      const error = diagnosticError(
        `Rust source ${filePath} is not reachable from any crate root.`,
        "Without a `mod` path from lib.rs, main.rs or a tests/bin/bench/example file, its `crate::` and `super::` paths cannot be resolved.",
        "Declare the module with `mod` from a reachable module, or exclude it from capture.",
      );
      if (reportLimit === undefined) throw error;
      reportLimit(filePath, error.message, undefined, "module");
      reportLimit(filePath, `Rust module path for ${filePath} is unknown because no captured crate root reaches it${unreadableManifest}.`, undefined, "module-path");
    }
  }
  return finalized.sort((left, right) => left.filePath.localeCompare(right.filePath));
};
