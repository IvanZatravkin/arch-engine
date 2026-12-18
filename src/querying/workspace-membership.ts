/** Purpose: Read captured package workspace membership without consulting the host file system. */
import path from "node:path";

import { isMap, isScalar, isSeq, parseDocument } from "yaml";

import { globRegex } from "../core/source-globs";
import type { SnapshotFileSystem } from "../snapshot";

const PNPM_WORKSPACE_PATH = "pnpm-workspace.yaml";
const ROOT_MANIFEST_PATH = "package.json";

export interface WorkspaceInputError {
  readonly kind: "parse-error";
  readonly filePath: string;
  readonly detail: string;
}

export interface WorkspaceMembership {
  readonly members: ReadonlyMap<string, string>;
  readonly ambiguous: ReadonlyMap<string, readonly string[]>;
  readonly inputErrors: readonly WorkspaceInputError[];
}

export type WorkspaceGlobMatcher = (pattern: string, filePath: string) => boolean;

type PatternResult =
  | { readonly ok: true; readonly patterns: readonly string[]; readonly sourceFile: string }
  | { readonly ok: false; readonly error: WorkspaceInputError };

const readSnapshotText = (files: SnapshotFileSystem, relativePath: string): string | undefined => {
  const direct = files.text(relativePath);
  if (direct !== undefined) return direct;
  const linked = files.snapshot.links[relativePath];
  return linked === undefined ? undefined : files.text(linked);
};

const isSnapshotPresent = (files: SnapshotFileSystem, relativePath: string): boolean =>
  files.listFiles().includes(relativePath) ||
  files.provenance.limits.some(({ path: entryPath }) => entryPath === relativePath);

const isExcludedBySelection = (files: SnapshotFileSystem): boolean => files.snapshot.uncaptured.some(({ path: p }) => p === ROOT_MANIFEST_PATH) && files.snapshot.uncaptured.every(({ path: p, reason }) => p !== ROOT_MANIFEST_PATH || reason === "not-selected");

const isValidPattern = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const body = value.startsWith("!") ? value.slice(1) : value;
  return body.trim().length > 0 && !value.includes("${");
};

const parsePnpmPatterns = (text: string): PatternResult => {
  const document = parseDocument(text, { schema: "core" });
  if (document.errors.length > 0) {
    return {
      ok: false,
      error: { kind: "parse-error", filePath: PNPM_WORKSPACE_PATH, detail: document.errors[0]!.message },
    };
  }
  if (document.warnings.length > 0) {
    return {
      ok: false,
      error: { kind: "parse-error", filePath: PNPM_WORKSPACE_PATH, detail: document.warnings[0]!.message },
    };
  }
  const root = document.contents;
  if (!isMap(root)) {
    return {
      ok: false,
      error: { kind: "parse-error", filePath: PNPM_WORKSPACE_PATH, detail: "pnpm-workspace.yaml must define a YAML mapping" },
    };
  }
  if (!root.has("packages")) return { ok: true, patterns: [], sourceFile: PNPM_WORKSPACE_PATH };
  const packages = root.get("packages", true);
  if (!isSeq(packages)) {
    return {
      ok: false,
      error: { kind: "parse-error", filePath: PNPM_WORKSPACE_PATH, detail: "pnpm-workspace.yaml must define a packages sequence" },
    };
  }
  const patterns = packages.items.map((item) => isScalar(item) ? item.value : undefined);
  if (!patterns.every(isValidPattern)) {
    return {
      ok: false,
      error: {
        kind: "parse-error",
        filePath: PNPM_WORKSPACE_PATH,
        detail: "pnpm-workspace.yaml packages entries must be non-empty static strings",
      },
    };
  }
  return { ok: true, patterns, sourceFile: PNPM_WORKSPACE_PATH };
};

const parsePackageJsonPatterns = (files: SnapshotFileSystem): PatternResult => {
  const text = readSnapshotText(files, ROOT_MANIFEST_PATH);
  if (text === undefined) {
    if (isSnapshotPresent(files, ROOT_MANIFEST_PATH) && !isExcludedBySelection(files)) {
      return {
        ok: false,
        error: {
          kind: "parse-error",
          filePath: ROOT_MANIFEST_PATH,
          detail: "package.json is present in the snapshot inventory but was not captured",
        },
      };
    }
    return { ok: true, patterns: [], sourceFile: ROOT_MANIFEST_PATH };
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      error: {
        kind: "parse-error",
        filePath: ROOT_MANIFEST_PATH,
        detail: error instanceof Error ? error.message : String(error),
      },
    };
  }
  if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) {
    return {
      ok: false,
      error: { kind: "parse-error", filePath: ROOT_MANIFEST_PATH, detail: "package.json must contain a JSON object" },
    };
  }
  const workspaces = (manifest as { workspaces?: unknown }).workspaces;
  if (workspaces === undefined) return { ok: true, patterns: [], sourceFile: ROOT_MANIFEST_PATH };
  let patterns: unknown;
  if (Array.isArray(workspaces)) {
    patterns = workspaces;
  } else if (typeof workspaces === "object" && workspaces !== null) {
    const packages = (workspaces as { packages?: unknown }).packages;
    if (packages === undefined) return { ok: true, patterns: [], sourceFile: ROOT_MANIFEST_PATH };
    patterns = packages;
  }
  if (!Array.isArray(patterns) || !patterns.every(isValidPattern)) {
    return {
      ok: false,
      error: {
        kind: "parse-error",
        filePath: ROOT_MANIFEST_PATH,
        detail: "package.json workspaces must list non-empty static string patterns",
      },
    };
  }
  return { ok: true, patterns, sourceFile: ROOT_MANIFEST_PATH };
};

const resolvePatterns = (files: SnapshotFileSystem): PatternResult => {
  if (isSnapshotPresent(files, PNPM_WORKSPACE_PATH)) {
    const text = readSnapshotText(files, PNPM_WORKSPACE_PATH);
    if (text === undefined) {
      return {
        ok: false,
        error: {
          kind: "parse-error",
          filePath: PNPM_WORKSPACE_PATH,
          detail: "pnpm-workspace.yaml is present in the snapshot inventory but was not captured",
        },
      };
    }
    return parsePnpmPatterns(text);
  }
  return parsePackageJsonPatterns(files);
};

// Strip `!` before normalizing so `..` segments cannot eat the negation prefix.
const normalizePattern = (rawBody: string): string | undefined => {
  const body = path.posix.normalize(rawBody.replace(/\\/gu, "/"));
  if (body === ".." || body.startsWith("../") || path.posix.isAbsolute(body)) return undefined;
  return path.posix.join(body, ROOT_MANIFEST_PATH);
};

const compilePattern = (pattern: string, matchGlob?: WorkspaceGlobMatcher): ((manifestPath: string) => boolean) => {
  if (matchGlob !== undefined) return (manifestPath) => matchGlob(pattern, manifestPath);
  const regex = globRegex(pattern);
  return (manifestPath) => regex.test(manifestPath);
};

const buildMembershipPredicate = (
  patterns: readonly string[],
  sourceFile: string,
  matchGlob?: WorkspaceGlobMatcher,
): { readonly ok: true; readonly matches: (directory: string) => boolean } | { readonly ok: false; readonly error: WorkspaceInputError } => {
  if (patterns.length === 0) return { ok: true, matches: () => false };
  try {
    const includes: ((manifestPath: string) => boolean)[] = [];
    const excludes: ((manifestPath: string) => boolean)[] = [];
    for (const pattern of patterns) {
      const excluded = pattern.startsWith("!");
      const normalized = normalizePattern(excluded ? pattern.slice(1) : pattern);
      if (normalized === undefined) continue;
      const compiled = compilePattern(normalized, matchGlob);
      if (excluded) excludes.push(compiled);
      else includes.push(compiled);
    }
    return {
      ok: true,
      matches: (directory) => {
        const manifestPath = path.posix.join(directory, ROOT_MANIFEST_PATH);
        return includes.some((include) => include(manifestPath)) &&
          !excludes.some((exclude) => exclude(manifestPath));
      },
    };
  } catch (error) {
    return {
      ok: false,
      error: {
        kind: "parse-error",
        filePath: sourceFile,
        detail: error instanceof Error ? error.message : String(error),
      },
    };
  }
};

/** Resolve captured workspace package membership, surfacing ambiguity and parse limits explicitly. */
export const workspaceMembership = (
  files: SnapshotFileSystem,
  matchGlob?: WorkspaceGlobMatcher,
): WorkspaceMembership => {
  const empty = (inputErrors: readonly WorkspaceInputError[] = []): WorkspaceMembership => ({
    ambiguous: new Map(),
    inputErrors,
    members: new Map(),
  });
  const resolved = resolvePatterns(files);
  if (!resolved.ok) return empty([resolved.error]);
  const predicate = buildMembershipPredicate(resolved.patterns, resolved.sourceFile, matchGlob);
  if (!predicate.ok) return empty([predicate.error]);

  const inputErrors: WorkspaceInputError[] = [];
  const grouped = new Map<string, string[]>();
  for (const manifestPath of files.listFiles()) {
    if (!manifestPath.endsWith(`/${ROOT_MANIFEST_PATH}`) || manifestPath === ROOT_MANIFEST_PATH) continue;
    const directory = path.posix.dirname(manifestPath);
    let included: boolean;
    try {
      included = predicate.matches(directory);
    } catch (error) {
      return empty([{
        kind: "parse-error",
        filePath: resolved.sourceFile,
        detail: error instanceof Error ? error.message : String(error),
      }]);
    }
    if (!included) continue;
    const text = readSnapshotText(files, manifestPath);
    if (text === undefined) {
      inputErrors.push({
        kind: "parse-error",
        filePath: manifestPath,
        detail: `${manifestPath} is present in the snapshot inventory but was not captured`,
      });
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      inputErrors.push({
        kind: "parse-error",
        filePath: manifestPath,
        detail: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      inputErrors.push({
        kind: "parse-error",
        filePath: manifestPath,
        detail: `${manifestPath} must contain a JSON object`,
      });
      continue;
    }
    const name = (parsed as { name?: unknown }).name;
    if (typeof name !== "string" || name.trim().length === 0) continue;
    grouped.set(name, [...(grouped.get(name) ?? []), directory]);
  }

  const members = new Map<string, string>();
  const ambiguous = new Map<string, readonly string[]>();
  for (const [name, directories] of grouped) {
    if (directories.length === 1) members.set(name, directories[0]!);
    else ambiguous.set(name, directories);
  }
  return { ambiguous, inputErrors, members };
};

/** Package names retain all matching directories so consumers can treat ambiguity explicitly. */
export const workspacePackages = (
  files: SnapshotFileSystem,
  matchGlob?: WorkspaceGlobMatcher,
): ReadonlyMap<string, readonly string[]> => {
  const { ambiguous, members } = workspaceMembership(files, matchGlob);
  const packages = new Map<string, readonly string[]>();
  for (const [name, directory] of members) packages.set(name, [directory]);
  for (const [name, directories] of ambiguous) packages.set(name, directories);
  return packages;
};
