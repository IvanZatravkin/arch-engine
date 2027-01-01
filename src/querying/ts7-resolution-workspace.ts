/** Purpose: Retry failed native package lookups with the unique captured member's build layout. */
import path from "node:path";
import {
  ModuleKind, type API, type ModuleResolver, type RawCompilerOptions, type ResolutionMode, type ResolvedModule,
  type Snapshot,
} from "typescript7/sync";

import type { SnapshotFileSystem } from "../snapshot";
import { memberOptions } from "./ts7-config";
import { manifestAt, packageNameOf } from "./ts7-resolution-targets";
import type { ModuleTarget } from "./typescript-evidence";
import { workspaceMembership } from "./workspace-membership";

interface Package {
  readonly options: RawCompilerOptions;
  readonly resolver: ModuleResolver;
  readonly manifest: Record<string, unknown>;
}

export interface Lookup {
  readonly resolved?: ResolvedModule;
  readonly target?: ModuleTarget;
}

const within = (root: string, target: string): boolean => {
  const relative = path.relative(root, target);
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
};

const entryCandidates = (directory: string, pkg: Package, subpath: string): string[] => {
  if (subpath) return [`.${subpath}`];
  const { types, typings, module, main } = pkg.manifest;
  const { rootDir, outDir, declarationDir } = pkg.options;
  const candidates = new Set<string>();
  for (const entry of [types, typings, module, main]) {
    if (typeof entry !== "string" || !entry.length) continue;
    const target = path.resolve(directory, entry);
    if (!within(directory, target)) continue;
    const build = [outDir, declarationDir].find((dir) => dir !== undefined && within(dir, target));
    if (build !== undefined && rootDir !== undefined) {
      const source = path.resolve(rootDir, path.relative(build, target));
      if (within(directory, source)) candidates.add(`./${path.relative(directory, source)}`);
    }
    candidates.add(`./${path.relative(directory, target)}`);
  }
  candidates.add("./index");
  return [...candidates];
};

const privateScope = (bytes: ReadonlyMap<string, string>, importer: string): string | undefined => {
  for (let current = importer; ; current = path.dirname(current)) {
    if (bytes.has(path.join(current, "package.json"))) return current;
    if (path.dirname(current) === current) return undefined;
  }
};

const resolveMember = (
  pkg: Package, snapshot: Snapshot, directory: string, name: string, mode: ResolutionMode | undefined,
): ResolvedModule | undefined => {
  const resolve = (specifier: string) =>
    pkg.resolver.resolveModuleName(specifier, directory, mode, { snapshot }).resolvedModule;
  const hit = resolve(name);
  if (hit !== undefined || name.startsWith("#") || Object.hasOwn(pkg.manifest, "exports")) return hit;
  const subpath = name.slice(packageNameOf(name).length);
  for (const entry of entryCandidates(directory, pkg, subpath)) {
    if (!within(directory, path.resolve(directory, entry))) continue;
    const result = resolve(entry);
    if (result !== undefined) return result;
  }
  return undefined;
};

export const workspaceLookup = (
  api: API, snapshot: Snapshot, files: SnapshotFileSystem, bytes: ReadonlyMap<string, string>,
  options: RawCompilerOptions, createResolver: (options: RawCompilerOptions) => ModuleResolver,
) => {
  const membership = workspaceMembership(files);
  const members = new Set(membership.members.values());
  const packages = new Map<string, Package>();
  for (const [file, text] of bytes) {
    if (path.basename(file) !== "package.json") continue;
    const directory = path.dirname(file);
    const manifest = manifestAt(text);
    if (manifest === undefined || (manifest.imports === undefined && !members.has(files.relative(directory)!))) continue;
    const local = memberOptions(api, bytes, directory, options);
    if (local !== undefined) packages.set(directory, { manifest, options: local, resolver: createResolver(local) });
  }

  return (name: string, importer: string, mode: ResolutionMode | undefined): Lookup | undefined => {
    if (/^[./]/u.test(name) || name.includes("?")) return undefined;
    const packageName = packageNameOf(name);
    const ambiguous = membership.ambiguous.get(packageName);
    if (ambiguous !== undefined) return { target: {
      state: "local-missing", candidates: [...ambiguous].sort(), reason: `ambiguous workspace package ${packageName}`,
    } };
    const member = membership.members.get(packageName);
    const root = name.startsWith("#") ? privateScope(bytes, importer) : member === undefined ? undefined : files.absolute(member);
    if (root === undefined) return undefined;
    const pkg = packages.get(root);
    const directory = name.startsWith("#") ? importer : root;
    if (pkg !== undefined) {
      const resolve = (as: ResolutionMode | undefined) => resolveMember(pkg, snapshot, directory, name, as);
      if (!mode) {
        const esm = resolve(ModuleKind.ESNext);
        const cjs = resolve(ModuleKind.CommonJS);
        if (esm?.resolvedFileName !== cjs?.resolvedFileName) {
          const candidates = [esm, cjs].flatMap((hit) => hit ? [files.relative(hit.resolvedFileName) ?? hit.resolvedFileName] : []);
          return { target: { state: "local-missing", candidates, reason: `conflicting workspace modes for ${name}` } };
        }
      }
      const resolved = resolve(mode);
      if (resolved !== undefined) return { resolved };
    }
    return { target: {
      state: "local-missing", candidates: [files.relative(root)!],
      reason: `captured package does not resolve ${name} in the requested mode`,
    } };
  };
};
