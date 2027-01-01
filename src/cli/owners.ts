/** Purpose: The `arch-engine owners` command: verify shared owners via engine facts, sync ARCHLENS.md safely, emit ESLint snippets, and run advisory checks. */
import fs from "node:fs";
import path from "node:path";

import type { ArchitectureFinding } from "../core";
import { openEngine, readLimits, typescript } from "../engine";
import { sourceTreeFactsKey, type ReviewSourceTree } from "../querying";
import {
  emitEslintOwnersConfig,
  governedFolders,
  managedArchLensFolders,
  parseOwnersManifest,
  removeOwnersSection,
  renderOwnersSection,
  scopedBypassFindings,
  syncArchLensDocument,
  testOnlyExportFindings,
  verifyOwners,
  type OwnerFacts,
  type OwnerVerification,
} from "../rules";
import { captureDirectory, captureGit, defaultCapture, snapshotLimits, type Snapshot } from "../snapshot";
import { runGitCapture } from "../snapshot/git";

import { UsageError, parseFlags } from "./args";
import { archLensFolder, archLensRelative, checkUnsafeGuideTarget, writeGuideAtomically } from "./owners-fs";

type OwnerLimit = { readonly detail: string; readonly location?: { readonly file: string } };

const USAGE = "Usage: arch-engine owners [--config FILE] [--tsconfig FILE] [--dir DIR | --rev REV [--repo DIR]] [--check] [--eslint] [--advisory] [--base REF] [--json]";

const splitNullPaths = (buffer: Buffer): string[] =>
  buffer.toString("utf8").split("\0").filter((entry) => entry.length > 0);

const captureSnapshot = (dir: string, rev: string | undefined, repo: string): Snapshot => {
  const extra = {
    capture: (filePath: string) =>
      defaultCapture(filePath) ||
      filePath.endsWith(".md") ||
      filePath === "arch-owners.json",
  };
  return rev === undefined ? captureDirectory(dir, path.basename(path.resolve(dir)), extra) : captureGit(repo, rev, extra);
};

const loadManifest = (
  snapshot: Snapshot,
  dir: string,
  rev: string | undefined,
  repo: string,
  configPath: string,
  explicitConfig: boolean,
): { readonly text: string; readonly source: string; readonly label: string } => {
  const normalized = configPath.replace(/\\/gu, "/").replace(/^\.\//u, "");
  if (rev === undefined) {
    const file = path.isAbsolute(configPath) ? configPath : path.resolve(dir, configPath);
    return { text: fs.readFileSync(file, "utf8"), source: `${configPath} (working tree)`, label: configPath };
  }
  if (!path.isAbsolute(configPath) && snapshot.files[normalized] !== undefined) {
    return { text: snapshot.files[normalized]!, source: `${normalized}@${rev}`, label: `${normalized}@${rev}` };
  }
  if (!explicitConfig) {
    throw new UsageError(`Manifest ${normalized} not found at revision ${rev}; pass --config FILE explicitly to apply an external policy.`);
  }
  const external = path.isAbsolute(configPath)
    ? configPath
    : fs.existsSync(path.resolve(configPath)) ? path.resolve(configPath) : path.resolve(repo, configPath);
  return {
    text: fs.readFileSync(external, "utf8"),
    source: `external policy ${external} (applied to ${rev})`,
    label: external,
  };
};

const dedupeLimits = (limits: readonly OwnerLimit[]): OwnerLimit[] => {
  const seen = new Set<string>();
  return limits.filter((limit) => {
    const key = `${limit.location?.file ?? ""}\0${limit.detail}`;
    return seen.has(key) ? false : (seen.add(key), true);
  });
};

const collectOwnerFacts = (snapshot: Snapshot, tsconfig: string): OwnerFacts => {
  const presentFiles = [
    ...Object.keys(snapshot.files),
    ...snapshot.uncaptured.filter((entry) => entry.kind !== "directory").map((entry) => entry.path),
  ];
  const snapLimits: OwnerLimit[] = snapshotLimits(snapshot).map((entry) => ({
    detail: `${entry.path} was not captured (${entry.reason}).`,
    location: { file: entry.path },
  }));
  const hasTsOrJs = Object.keys(snapshot.files).some((filePath) => /\.[cm]?[jt]sx?$/iu.test(filePath));
  const hasTsconfig = snapshot.files[tsconfig] !== undefined;
  if (!hasTsOrJs || !hasTsconfig) {
    const missing: OwnerLimit[] = [];
    if (!hasTsconfig) missing.push({ detail: `TypeScript config ${tsconfig} was not captured.` });
    if (!hasTsOrJs) missing.push({ detail: "No TypeScript or JavaScript files were captured." });
    return { presentFiles, uncaptured: snapshot.uncaptured, limits: dedupeLimits([...missing, ...snapLimits]) };
  }
  const engine = openEngine(snapshot, {
    providers: [typescript({ mode: "review", includeSymbolRelations: true, tsconfig })],
  });
  const tree = engine.facts(sourceTreeFactsKey)[0] as ReviewSourceTree | undefined;
  const engineLimits = readLimits(engine);
  const coveredUncaptured = new Set(engineLimits.filter((l) => l.kind === "uncaptured" && l.location !== undefined).map((l) => l.location!.file));
  const extraLimits: OwnerLimit[] = [
    ...(tree?.typescriptEvidence === undefined && engineLimits.length === 0 ? [{ detail: "TypeScript evidence was not produced." }] : []),
    ...(tree?.typescriptEvidence !== undefined && tree.typescriptEvidence.modules.length === 0
      ? [{ detail: "TypeScript evidence analysed zero modules." }]
      : []),
    ...snapLimits.filter((l) => l.location === undefined || !coveredUncaptured.has(l.location.file)),
  ];
  return {
    evidence: tree?.typescriptEvidence,
    presentFiles,
    uncaptured: snapshot.uncaptured,
    limits: dedupeLimits([...engineLimits, ...extraLimits]),
  };
};

const readChangedFiles = (root: string, base: string | undefined, rev: string | undefined): string[] | undefined => {
  if (base === undefined) return undefined;
  if (base.startsWith("-") || /[\0-\x1f]/u.test(base)) throw new UsageError(`Invalid Git base ref: ${base}`);
  if (rev !== undefined) {
    return [...new Set(splitNullPaths(runGitCapture(root, ["diff", "--relative", "--name-only", "-z", "--end-of-options", `${base}...${rev}`])))];
  }
  const tracked = splitNullPaths(runGitCapture(root, ["diff", "--relative", "--name-only", "-z", "--end-of-options", base]));
  const untracked = splitNullPaths(runGitCapture(root, ["ls-files", "--others", "--exclude-standard", "-z"]));
  return [...new Set([...tracked, ...untracked])];
};

const formatFinding = (item: ArchitectureFinding): string => {
  const location = item.source.line === undefined ? item.source.filePath : `${item.source.filePath}:${String(item.source.line)}`;
  return `ADVISORY [${item.ruleId}] ${location}: ${item.what}\n  Why: ${item.why}\n  Fix: ${item.how}`;
};

const printVerification = (verifications: readonly OwnerVerification[], drift: readonly string[], unsafe: readonly string[]): void => {
  for (const item of verifications) {
    const example = item.example === undefined ? "" : ` (example: ${item.example.file}:${String(item.example.line)})`;
    process.stdout.write(`owner ${item.declaration.id}: ${item.status}${item.signature ? ` — ${item.signature}` : ""}${example}\n`);
    for (const issue of item.issues) process.stderr.write(`ERROR [${issue.kind}] ${issue.id}: ${issue.message}\n`);
  }
  for (const file of drift) process.stderr.write(`DRIFT ${file}: ARCHLENS.md is out of sync with arch-owners.json.\n`);
  for (const message of unsafe) process.stderr.write(`ERROR [unsafe-guide] ${message}\n`);
};

/** Exit 0: ok (or advisory-only). 1: verification issue, drift with --check, or unsafe guide path. 2: bad flags or input. */
export const runOwners = async (argv: readonly string[]): Promise<number> => {
  try {
    const flags = parseFlags(argv, ["--config", "--tsconfig", "--dir", "--rev", "--repo", "--base"], ["--check", "--eslint", "--advisory", "--json"]);
    if (flags.positional.length > 0) throw new UsageError("Unexpected positional argument.");
    const check = flags.switches.has("--check");
    const eslint = flags.switches.has("--eslint");
    const advisory = flags.switches.has("--advisory");
    const json = flags.switches.has("--json");
    const rev = flags.values.get("--rev");
    const repo = flags.values.get("--repo") ?? ".";
    const dir = flags.values.get("--dir") ?? ".";
    const configPath = flags.values.get("--config") ?? "arch-owners.json";
    const explicitConfig = flags.values.has("--config");
    const tsconfig = (flags.values.get("--tsconfig") ?? "tsconfig.json").replace(/\\/gu, "/").replace(/^\.\//u, "");
    const base = flags.values.get("--base");
    if (eslint && (check || advisory || json || base !== undefined)) {
      throw new UsageError("--eslint cannot be combined with --check, --advisory, --json, or --base.");
    }
    if (rev !== undefined && !check && !eslint && !advisory) {
      throw new UsageError("--rev is read-only; pass --check, --eslint, or --advisory.");
    }
    const snapshot = captureSnapshot(dir, rev, repo);
    const loaded = loadManifest(snapshot, dir, rev, repo, configPath, explicitConfig);
    const manifest = parseOwnersManifest(loaded.text, loaded.label);
    if (eslint) {
      process.stdout.write(emitEslintOwnersConfig(manifest));
      return 0;
    }
    const facts = collectOwnerFacts(snapshot, tsconfig);
    const verifications = verifyOwners(facts, manifest);
    const active = new Set(governedFolders(manifest));
    const managed = managedArchLensFolders(snapshot.files);
    const skippedGuides = snapshot.uncaptured
      .filter((entry) => entry.reason !== "not-selected" && entry.reason !== "dependency-or-vcs-directory")
      .map((entry) => archLensFolder(entry.path))
      .filter((folder): folder is string => folder !== undefined);
    const folders = [...new Set([...active, ...managed, ...skippedGuides])].sort();
    const drift: string[] = [];
    const written: string[] = [];
    const unsafe: string[] = [];
    const planned: { folder: string; relative: string; existing: string | undefined; next: string }[] = [];
    const root = rev === undefined ? path.resolve(dir) : undefined;
    for (const folder of folders) {
      const relative = archLensRelative(folder);
      const unsafeReason = checkUnsafeGuideTarget(root, folder, relative, snapshot);
      if (unsafeReason !== undefined) {
        unsafe.push(unsafeReason);
        continue;
      }
      const existing = snapshot.files[relative];
      let next: string | undefined;
      try {
        next = active.has(folder)
          ? syncArchLensDocument(existing, renderOwnersSection(folder, verifications), folder)
          : existing === undefined ? undefined : removeOwnersSection(existing, relative);
      } catch (error) {
        unsafe.push((error as Error).message);
        continue;
      }
      if (next !== undefined && existing !== next) {
        if (check) drift.push(relative);
        else if (!advisory) planned.push({ folder, relative, existing, next });
      }
    }
    if (!check && !advisory && unsafe.length === 0) {
      for (const item of planned) {
        try {
          writeGuideAtomically(root!, item.folder, item.relative, item.existing, item.next);
          written.push(item.relative);
        } catch (error) {
          unsafe.push((error as Error).message);
        }
      }
    }
    const changedFiles = advisory ? readChangedFiles(rev === undefined ? dir : repo, base, rev) : undefined;
    const advisoryFindings = advisory
      ? [
        ...scopedBypassFindings(manifest, facts, { changedFiles, verifications }),
        ...testOnlyExportFindings(facts, { changedFiles }),
      ]
      : [];
    const advisoryGaps: OwnerLimit[] = advisory
      ? verifications.flatMap((item) => item.issues.filter((issue) => issue.kind !== "stale-allowlist").map((issue) => ({ detail: `${issue.id}: ${issue.message}` })))
      : [];
    const limits = dedupeLimits([...(facts.limits ?? []), ...unsafe.map((detail) => ({ detail })), ...advisoryGaps]);
    const incomplete = limits.length > 0;
    const issueCount = verifications.reduce((sum, item) => sum + item.issues.length, 0);
    if (json) {
      process.stdout.write(`${JSON.stringify({ manifestSource: loaded.source, verifications, drift, written, unsafe, advisory: advisoryFindings, incomplete, limits }, null, 2)}\n`);
    } else {
      if (rev !== undefined) process.stderr.write(`manifest: ${loaded.source}\n`);
      const printedUnsafe = !advisory || check;
      if (printedUnsafe) printVerification(verifications, drift, unsafe);
      const unsafeSet = new Set(printedUnsafe ? unsafe : []);
      for (const limit of limits) {
        if (!unsafeSet.has(limit.detail)) process.stderr.write(`INCOMPLETE: ${limit.detail}\n`);
      }
      for (const file of written) process.stdout.write(`wrote ${file}\n`);
      for (const item of advisoryFindings) process.stdout.write(`${formatFinding(item)}\n`);
      if (advisory && advisoryFindings.length === 0) {
        process.stdout.write(incomplete
          ? `advisory: 0 findings (incomplete: ${limits.map((l) => l.detail).join("; ")})\n`
          : "advisory: 0 findings\n");
      }
    }
    if (unsafe.length > 0 && (!advisory || check)) return 1;
    return advisory && !check ? 0 : issueCount > 0 || drift.length > 0 ? 1 : 0;
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n${error instanceof UsageError ? `${USAGE}\n` : ""}`);
    return 2;
  }
};
