/** Purpose: Resolve canonical module targets without policy verdicts. */
import { isBuiltin } from "node:module";
import path from "node:path";

import { ts, type Project } from "ts-morph";

import type { SnapshotFileSystem } from "../snapshot";
import {
  createCapturedResolver,
  packageNameOf,
  projectResolutionHost,
  resolutionHostOver,
  resolutionModeForUsage,
  resolveModuleWithWorkspace,
  withoutResourceQuery,
  workspaceResolutionHost,
  type WorkspaceMembershipInput,
} from "./workspace-resolution";
import type { ModuleTarget } from "./typescript-evidence";

type CompilerOptions = ReturnType<Project["getCompilerOptions"]>;

const dependencySections = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

/**
 * Read dependency names from the snapshot root's package.json.
 * Includes dependencies, dev/peer/optional dependencies; an absent manifest yields
 * an empty set. JSON errors propagate; results are not cached.
 */
const declaredPackageNames = (files: SnapshotFileSystem): ReadonlySet<string> => {
  const text = files.readFile(files.absolute("package.json"));
  if (text === undefined) return new Set();
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return new Set();
  const manifest = parsed as Record<string, unknown>;
  return new Set(dependencySections.flatMap((section) => {
    const entries = manifest[section];
    return entries !== null && typeof entries === "object" && !Array.isArray(entries)
      ? Object.keys(entries)
      : [];
  }));
};

export const isBareSpecifier = (specifier: string): boolean =>
  !specifier.startsWith(".") && !specifier.startsWith("/");

export const externalPackageName = (specifier: string, resolved: string | undefined, root: string): string | undefined => {
  if (!isBareSpecifier(specifier)) return undefined;
  if (resolved === undefined) return packageNameOf(specifier);
  const relative = path.relative(root, resolved);
  return resolved.includes(`${path.sep}node_modules${path.sep}`) || relative === ".." || relative.startsWith(`..${path.sep}`)
    ? packageNameOf(specifier)
    : undefined;
};

const canonicalPath = (files: SnapshotFileSystem, value: string): string => files.realpath(path.resolve(value));

const pathMappingMatch = (specifier: string, pattern: string): string | undefined => {
  const wildcard = pattern.indexOf("*");
  if (wildcard < 0) return pattern === specifier ? "" : undefined;
  const prefix = pattern.slice(0, wildcard);
  const suffix = pattern.slice(wildcard + 1);
  return specifier.startsWith(prefix) && specifier.endsWith(suffix)
    ? specifier.slice(prefix.length, specifier.length - suffix.length)
    : undefined;
};

export const moduleResolutionHost = (files: SnapshotFileSystem): ts.ModuleResolutionHost =>
  resolutionHostOver(files, files.root);

export const moduleResolutionHostWithOmissions = (
  files: SnapshotFileSystem,
  rootDirectory: string,
): ts.ModuleResolutionHost => {
  const host = resolutionHostOver(files, rootDirectory);
  const omittedFiles = new Set(files.provenance.limits.filter(({ kind }) => kind === "file")
    .map(({ path: filePath }) => path.resolve(files.root, filePath)));
  return {
    ...host,
    fileExists: (filePath) => host.fileExists(filePath) || omittedFiles.has(path.resolve(rootDirectory, filePath)),
  };
};

const resourceTarget = (
  specifier: string,
  importer: string,
  compilerOptions: CompilerOptions,
  rootDirectory: string,
  files: SnapshotFileSystem,
): string | undefined => {
  const pathsBasePath = typeof compilerOptions.pathsBasePath === "string" ? compilerOptions.pathsBasePath : rootDirectory;
  const base = path.resolve(rootDirectory, compilerOptions.baseUrl ?? pathsBasePath);
  const candidates = specifier.startsWith(".")
    ? [path.resolve(path.dirname(importer), specifier)]
    : Object.entries(compilerOptions.paths ?? {}).flatMap(([pattern, targets]) => {
        const match = pathMappingMatch(specifier, pattern);
        return match === undefined
          ? []
          : targets.map((target) =>
              path.resolve(base, target.replace("*", match)),
            );
      });
  return candidates.find((candidate) => files.exists(candidate));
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

interface ConsumerResolutionInput {
  compilerOptions: CompilerOptions;
  declaredPackages: ReadonlySet<string>;
  files: SnapshotFileSystem;
  importer: ts.SourceFile;
  specifier: ts.StringLiteralLike | undefined;
  rootDirectory?: string;
  membership?: WorkspaceMembershipInput;
}

/** A null target marks a local or nonliteral resolution failure. Undefined denotes a bare external. */
export const resolveModuleTarget = ({
  compilerOptions,
  declaredPackages,
  files,
  importer,
  specifier,
  rootDirectory = typeof compilerOptions.configFilePath === "string"
    ? path.dirname(compilerOptions.configFilePath)
    : path.dirname(importer.fileName),
  membership,
}: ConsumerResolutionInput, host = moduleResolutionHostWithOmissions(files, rootDirectory)): string | undefined | null => {
  if (specifier === undefined) return null;
  const mode = resolutionModeForUsage(importer, specifier, compilerOptions, host);
  const literal = resolveModuleWithWorkspace(specifier.text, importer.fileName, compilerOptions, host, mode, membership);
  // `?query` and `#fragment` are stripped only when the literal name does not resolve: `./a#x` may be a real file.
  const plainSpecifier = literal === undefined ? withoutResourceQuery(specifier.text) : specifier.text;
  const result = plainSpecifier === specifier.text
    ? literal
    : ts.resolveModuleName(plainSpecifier, importer.fileName, compilerOptions, host, undefined, undefined, mode).resolvedModule;
  if (result === null) return null;
  const resolved = result?.resolvedFileName ?? resourceTarget(plainSpecifier, importer.fileName, compilerOptions, rootDirectory, files);
  if (resolved !== undefined) return canonicalPath(files, path.resolve(rootDirectory, resolved));
  const matchingPaths = Object.keys(compilerOptions.paths ?? {}).filter(
    (pattern) => pathMappingMatch(plainSpecifier, pattern) !== undefined,
  );
  const catchAllExternal = matchingPaths.length > 0 && matchingPaths.every((pattern) => pattern === "*") &&
    (isBuiltin(plainSpecifier) || declaredPackages.has(packageNameOf(plainSpecifier)));
  return !isBareSpecifier(plainSpecifier) || plainSpecifier.startsWith("#") || (matchingPaths.length > 0 && !catchAllExternal)
    ? null
    : undefined;
};

/** Resolve a literal from its owning project. Unresolved local and nonliteral targets throw. */
const resolveConsumerTarget = ({ consumer, ...input }: ConsumerResolutionInput & {
  consumer: string;
}): string | undefined => {
  const target = resolveModuleTarget(input);
  return target === null ? resolutionFailure(consumer, input.specifier?.text) : target;
};

const captureSuffixes = ["", ".ts", ".tsx", ".js", ".json", "/index.ts", "/index.tsx", "/index.js"];

/** Whether a captured file sits at this path under any suffix the compiler tries. */
export const isCapturedFile = (inventory: ReadonlySet<string>, candidate: string): boolean =>
  captureSuffixes.some((suffix) => inventory.has(`${candidate}${suffix}`));

/** A `?query` or `#fragment` belongs to the specifier, so the literal path wins when it is captured. */
export const missingPlainSpecifier = (
  specifier: string,
  importerDirectory: string,
  root: string,
  isCaptured: (candidate: string) => boolean,
): string => {
  if (specifier.startsWith("#")) return specifier;
  const stripped = specifier.split(/[?#]/u)[0] ?? "";
  if (stripped === specifier || !(specifier.startsWith(".") || specifier.startsWith("/"))) return stripped;
  const literal = specifier.startsWith("/")
    ? path.resolve(root, specifier.slice(1))
    : path.resolve(importerDirectory, specifier);
  return isCaptured(path.relative(root, literal).split(path.sep).join("/")) ? specifier : stripped;
};

/** A bare name recorded as ambiguous among workspace members names its member directories as candidates. */
export const ambiguousWorkspaceTarget = (
  specifier: string,
  ambiguous: ReadonlyMap<string, readonly string[]>,
): ModuleTarget | undefined => {
  if (!isBareSpecifier(specifier)) return undefined;
  const name = packageNameOf(specifier);
  const directories = ambiguous.get(name);
  return directories === undefined
    ? undefined
    : { state: "local-missing", candidates: [...directories].sort(), reason: `ambiguous workspace package ${name}` };
};

export {
  canonicalPath,
  createCapturedResolver,
  declaredPackageNames,
  packageNameOf,
  projectResolutionHost,
  resolveConsumerTarget,
  workspaceResolutionHost,
};
export type {
  CapturedResolver,
  ResolveSpecifierOptions,
  ResolverLimitsInput,
  UncapturedLimitEntry,
  WorkspaceMembershipInput,
  WorkspaceMembershipRecord,
} from "./workspace-resolution";
