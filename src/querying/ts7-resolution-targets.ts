/** Purpose: Describe unbound imports and resource endpoints without creating compiler bindings. */
import { isBuiltin } from "node:module";
import path from "node:path";
import type { RawCompilerOptions } from "typescript7/sync";

import type { SnapshotFileSystem } from "../snapshot";
import { dependencyNames, isBareSpecifier, packageNameOf } from "./module-specifiers";
import type { ModuleTarget } from "./typescript-evidence";

export { isBareSpecifier, packageNameOf };

export const manifestAt = (text: string | undefined): Record<string, unknown> | undefined => {
  if (text === undefined) return undefined;
  try {
    const manifest: unknown = JSON.parse(text);
    if (manifest !== null && typeof manifest === "object" && !Array.isArray(manifest)) return manifest as Record<string, unknown>;
  } catch (error) {
    // The module collector reports malformed manifests in its own strict or tolerant scope.
    if (!(error instanceof SyntaxError)) throw error;
  }
  return undefined;
};

export const mappedPaths = (paths: RawCompilerOptions["paths"], name: string) => {
  if (paths === undefined) return undefined;
  const exact = Object.hasOwn(paths, name);
  const pattern = exact ? name : Object.keys(paths).filter((key) => {
    const star = key.indexOf("*");
    return star >= 0 && name.length >= key.length - 1 && name.startsWith(key.slice(0, star)) && name.endsWith(key.slice(star + 1));
  }).sort((a, b) => b.indexOf("*") - a.indexOf("*"))[0];
  if (pattern === undefined) return undefined;
  const star = pattern.indexOf("*");
  const part = exact ? "" : name.slice(star, name.length - (pattern.length - star - 1));
  return { pattern, targets: paths[pattern]!.map((target) => target.replace("*", () => part)) };
};

const candidateFiles = (absolute: string): string[] => {
  const suffixes = [".ts", ".tsx", ".d.ts", ".js", ".jsx", ".json"];
  const variants = [absolute, ...suffixes.map((suffix) => absolute + suffix),
    ...suffixes.map((suffix) => path.join(absolute, "index" + suffix))];
  if (/\.jsx?$/iu.test(absolute)) variants.unshift(...suffixes.slice(0, 3).map((ext) => absolute.replace(/\.jsx?$/iu, ext)));
  if (/\.[mc]js$/iu.test(absolute)) variants.unshift(absolute.replace(/js$/iu, "ts"));
  return variants;
};

export const capturedTarget = (files: SnapshotFileSystem, absolute: string): ModuleTarget => {
  const relative = files.relative(absolute);
  if (relative === undefined) return { state: "local-missing", reason: "outside the captured project" };
  const file = files.snapshot.links[relative] ?? relative;
  return { state: file.split("/").includes("node_modules") ? "external" : "internal", file };
};

export const missingTarget = (
  files: SnapshotFileSystem, bytes: ReadonlyMap<string, string>, options: RawCompilerOptions, baseUrl: string | undefined,
) => {
  const omitted = new Set(files.provenance.limits.filter(({ kind }) => kind === "file").map(({ path: file }) => file));
  // The directory capture inventories unselected assets without supplying text to the compiler.
  const resources = new Set<string>();
  for (const { kind, reason, path: file } of files.snapshot.uncaptured) {
    if (kind !== "file" || reason !== "not-selected" || omitted.has(file)) continue;
    if (/\.json$/iu.test(file) || file.split("/").includes("node_modules")) continue;
    resources.add(file);
  }
  // Only the provider's listing applies path exclusions to inventory-only resources.
  let visible: Set<string> | undefined;
  const visibleResource = (file: string): boolean => {
    if (!resources.has(file)) return false;
    visible ??= new Set(files.listFiles());
    return visible.has(file);
  };
  const manifest = manifestAt(bytes.get(files.absolute("package.json")));
  const declared = dependencyNames(manifest);
  return (name: string, directory: string): ModuleTarget => {
    const mapped = mappedPaths(options.paths, name);
    const relative = !isBareSpecifier(name);
    const local = name.startsWith("/") ? path.resolve(files.root, name.slice(1)) : path.resolve(directory, name);
    const paths = relative ? [local] : mapped?.targets ?? [];
    const base = baseUrl === undefined || relative || mapped !== undefined ? [] : [path.resolve(baseUrl, name)];
    const candidates = paths.map((file) => path.relative(files.root, file).split(path.sep).join("/"));
    for (const target of [...paths, ...base]) {
      const file = files.relative(target);
      if (file === undefined) continue;
      if (!/\.[cm]?[jt]sx?$/iu.test(target) && (bytes.has(target) || visibleResource(file))) {
        return capturedTarget(files, target);
      }
      const missing = candidateFiles(target).map((entry) => files.relative(entry))
        .find((entry) => entry !== undefined && omitted.has(entry));
      if (missing !== undefined) return { state: "uncaptured", file: missing };
    }
    if (relative) return { state: "local-missing", candidates, reason: "relative/absolute project import" };
    if (name.startsWith("#") && mapped === undefined) {
      return { state: "local-missing", candidates: [], reason: "package-private import requires captured package imports mapping" };
    }
    const builtin = isBuiltin(name);
    const known = declared.has(packageNameOf(name));
    if (mapped !== undefined && !(mapped.pattern === "*" && (builtin || known))) {
      return { state: "local-missing", candidates, reason: `tsconfig paths: ${mapped.pattern}` };
    }
    for (const entry of base) {
      const file = files.relative(entry);
      if (file !== undefined && candidateFiles(entry).some((candidate) => bytes.has(candidate))) {
        return { state: "local-missing", candidates: [file], reason: "baseUrl target present in inventory but unavailable to compiler" };
      }
    }
    if (builtin || known) return { state: "external", reason: builtin ? "Node built-in" : "declared package" };
    return { state: "unclassified", reason: "bare module has no captured resolution or declaration" };
  };
};
