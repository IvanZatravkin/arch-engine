/** Purpose: Interpret captured dependency names and report unresolved imports across compiler versions. */
import type { SnapshotFileSystem } from "../snapshot";

export const isBareSpecifier = (specifier: string): boolean =>
  !specifier.startsWith(".") && !specifier.startsWith("/");

export const packageNameOf = (specifier: string): string => {
  const segments = specifier.split(/[/?#]/u);
  return specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0] ?? "";
};

const dependencySections = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

export const dependencyNames = (manifest: Record<string, unknown> | undefined): ReadonlySet<string> =>
  new Set(dependencySections.flatMap((section) => {
    const entries = manifest?.[section];
    return entries !== null && typeof entries === "object" && !Array.isArray(entries)
      ? Object.keys(entries)
      : [];
  }));

/**
 * Read dependency names from the snapshot root's package.json.
 * Includes dependencies, dev/peer/optional dependencies; an absent manifest yields
 * an empty set. JSON errors propagate; results are not cached.
 */
export const declaredPackageNames = (files: SnapshotFileSystem): ReadonlySet<string> => {
  const text = files.readFile(files.absolute("package.json"));
  if (text === undefined) return new Set();
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return new Set();
  return dependencyNames(parsed as Record<string, unknown>);
};

export const resolutionFailure = (consumer: string, specifier: string | undefined): never => {
  throw new Error(
    `WHAT: ${consumer} has an unresolved ${specifier === undefined ? "non-literal dynamic import" : `internal import '${specifier}'`}.\n` +
      "WHY: The observed module target must be statically resolvable before consumer relations can be collected; otherwise dependency traversal and cardinality are incomplete.\n" +
      `HOW: ${specifier === undefined
        ? "Remove the dynamic dependency or rehome loading with its owner if it is unnecessary or wrongly owned; if it remains intentional, make the target statically resolvable with literal imports or an explicit registry of literal module loaders."
        : "Remove the import or rehome its responsibility if the dependency is unnecessary or wrongly owned; if it remains intentional, make the specifier resolvable by correcting the specifier, compiler path mapping, or target file."}`,
  );
};
