/** Purpose: Parse `[workspace.lints]` and crate `[lints]` declarations from Cargo manifests. */
export type CargoLintLevel = "allow" | "warn" | "deny" | "forbid";
export type CargoLintScope = "workspace" | "crate";

export interface RustCargoLintFact {
  readonly scope: CargoLintScope;
  readonly crate?: string;
  readonly manifest: string;
  readonly line: number;
  readonly tool: string;
  readonly lint: string;
  readonly level: CargoLintLevel;
  readonly inherited: boolean;
  readonly priority?: number;
}

export interface CargoManifestLike {
  readonly file: string;
  readonly doc: Record<string, unknown>;
  readonly lineOf: (parts: readonly string[]) => number | undefined;
}

export interface CargoLimitEntry {
  readonly file: string;
  readonly line?: number;
  readonly kind: "parse-error" | "not-collected";
  readonly detail: string;
}

export interface WorkspaceLintTable {
  readonly lints: readonly RustCargoLintFact[];
  readonly hasTable: boolean;
  readonly tools: ReadonlySet<string>;
}

const LINT_LEVELS = new Set<string>(["allow", "warn", "deny", "forbid"]);
const isTable = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isLintLevel = (value: unknown): value is CargoLintLevel =>
  typeof value === "string" && LINT_LEVELS.has(value);

const parseLintEntry = (
  raw: unknown,
  file: string,
  line: number,
  label: string,
  limits: CargoLimitEntry[],
): { readonly level: CargoLintLevel; readonly priority?: number } | undefined => {
  if (typeof raw === "string") {
    if (isLintLevel(raw)) return { level: raw };
    limits.push({ file, line, kind: "parse-error", detail: `${label} has invalid lint level "${raw}"` });
    return undefined;
  }
  if (!isTable(raw)) {
    limits.push({ file, line, kind: "parse-error", detail: `${label} must be a lint level string or table` });
    return undefined;
  }
  if (!isLintLevel(raw.level)) {
    limits.push({ file, line, kind: "parse-error", detail: `${label} has invalid or missing lint level` });
    return undefined;
  }
  if (raw.priority !== undefined && (typeof raw.priority !== "number" || !Number.isFinite(raw.priority))) {
    limits.push({ file, line, kind: "parse-error", detail: `${label} has non-numeric lint priority` });
    return undefined;
  }
  return { level: raw.level, ...(raw.priority === undefined ? {} : { priority: raw.priority }) };
};

const collectToolEntries = (
  scope: CargoLintScope,
  crateId: string | undefined,
  manifest: CargoManifestLike,
  prefix: readonly string[],
  rawTool: Record<string, unknown>,
  emitted: Map<string, RustCargoLintFact>,
  limits: CargoLimitEntry[],
): void => {
  const tool = prefix[prefix.length - 1]!;
  for (const [lint, rawEntry] of Object.entries(rawTool)) {
    if (scope === "crate" && lint === "workspace") continue;
    const line = manifest.lineOf([...prefix, lint]) ?? manifest.lineOf(prefix) ?? manifest.lineOf(prefix.slice(0, -1)) ?? 1;
    const parsed = parseLintEntry(rawEntry, manifest.file, line, `[${[...prefix, lint].join(".")}]`, limits);
    if (parsed === undefined) continue;
    emitted.set(`${tool}\0${lint}`, {
      scope, ...(crateId === undefined ? {} : { crate: crateId }), manifest: manifest.file, line,
      tool, lint, level: parsed.level, inherited: false,
      ...(parsed.priority === undefined ? {} : { priority: parsed.priority }),
    });
  }
};

export const collectWorkspaceLints = (
  root: CargoManifestLike | undefined,
  limits: CargoLimitEntry[],
): WorkspaceLintTable => {
  const empty: WorkspaceLintTable = { lints: [], hasTable: false, tools: new Set() };
  const workspace = root !== undefined && isTable(root.doc.workspace) ? root.doc.workspace : undefined;
  if (root === undefined || workspace?.lints === undefined) return empty;
  if (!isTable(workspace.lints)) {
    limits.push({ file: root.file, line: root.lineOf(["workspace", "lints"]) ?? 1, kind: "parse-error", detail: "[workspace.lints] must be a table" });
    return empty;
  }
  const emitted = new Map<string, RustCargoLintFact>();
  const tools = new Set<string>();
  for (const [tool, rawTool] of Object.entries(workspace.lints)) {
    if (!isTable(rawTool)) {
      const line = root.lineOf(["workspace", "lints", tool]) ?? root.lineOf(["workspace", "lints"]) ?? 1;
      limits.push({ file: root.file, line, kind: "parse-error", detail: `[workspace.lints.${tool}] must be a table` });
      continue;
    }
    tools.add(tool);
    collectToolEntries("workspace", undefined, root, ["workspace", "lints", tool], rawTool, emitted, limits);
  }
  return { lints: [...emitted.values()], hasTable: true, tools };
};

const applyWorkspaceInheritance = (
  manifest: CargoManifestLike,
  crateId: string,
  prefix: readonly string[],
  flag: unknown,
  workspace: WorkspaceLintTable,
  emitted: Map<string, RustCargoLintFact>,
  limits: CargoLimitEntry[],
  toolFilter?: string,
): boolean => {
  const line = manifest.lineOf([...prefix, "workspace"]) ?? manifest.lineOf(prefix) ?? manifest.lineOf(["lints"]) ?? 1;
  const label = `[${prefix.join(".")}]`;
  if (flag !== true) {
    limits.push({ file: manifest.file, line, kind: "parse-error", detail: `${label}.workspace must be true` });
    return false;
  }
  const missing = !workspace.hasTable || (toolFilter !== undefined && !workspace.tools.has(toolFilter));
  if (missing) {
    const target = toolFilter === undefined ? "[workspace.lints]" : `[workspace.lints.${toolFilter}]`;
    limits.push({ file: manifest.file, line, kind: "not-collected", detail: `${label} inherits from ${target}, which is missing or uncaptured` });
    return true;
  }
  for (const wl of workspace.lints) {
    if (toolFilter !== undefined && wl.tool !== toolFilter) continue;
    emitted.set(`${wl.tool}\0${wl.lint}`, {
      scope: "crate", crate: crateId, manifest: manifest.file, line, tool: wl.tool, lint: wl.lint,
      level: wl.level, inherited: true, ...(wl.priority === undefined ? {} : { priority: wl.priority }),
    });
  }
  return true;
};

export const collectCrateLints = (
  manifest: CargoManifestLike,
  crateId: string,
  workspace: WorkspaceLintTable,
  limits: CargoLimitEntry[],
): { readonly lints: readonly RustCargoLintFact[]; readonly hasLints: boolean; readonly lintsInherited: boolean } => {
  if (manifest.doc.lints === undefined) return { lints: [], hasLints: false, lintsInherited: false };
  if (!isTable(manifest.doc.lints)) {
    limits.push({ file: manifest.file, line: manifest.lineOf(["lints"]) ?? 1, kind: "parse-error", detail: "[lints] must be a table" });
    return { lints: [], hasLints: false, lintsInherited: false };
  }
  const lintsDoc = manifest.doc.lints;
  const emitted = new Map<string, RustCargoLintFact>();
  let lintsInherited = false;
  if (lintsDoc.workspace !== undefined) {
    lintsInherited = applyWorkspaceInheritance(manifest, crateId, ["lints"], lintsDoc.workspace, workspace, emitted, limits) || lintsInherited;
  }
  for (const [tool, rawTool] of Object.entries(lintsDoc)) {
    if (tool === "workspace") continue;
    if (!isTable(rawTool)) {
      const line = manifest.lineOf(["lints", tool]) ?? manifest.lineOf(["lints"]) ?? 1;
      limits.push({ file: manifest.file, line, kind: "parse-error", detail: `[lints.${tool}] must be a table` });
      continue;
    }
    if (rawTool.workspace !== undefined) {
      lintsInherited = applyWorkspaceInheritance(manifest, crateId, ["lints", tool], rawTool.workspace, workspace, emitted, limits, tool) || lintsInherited;
    }
    collectToolEntries("crate", crateId, manifest, ["lints", tool], rawTool, emitted, limits);
  }
  return { lints: [...emitted.values()], hasLints: emitted.size > 0, lintsInherited };
};
