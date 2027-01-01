/** Purpose: Parse and verify (over resolved engine facts) repo-owned shared-function declarations from `arch-owners.json`. */
import { globRegex, literalDirectoryPrefix } from "../core/source-globs";
import type { DeclRef, TypeScriptEvidence } from "../querying";

import { OWNERS_END, OWNERS_START } from "./owners-doc";

export interface OwnerAllowEntry { readonly file: string; readonly reason: string; }
export interface OwnerRef { readonly file: string; readonly export: string; }
export interface OwnerDeclaration {
  readonly id: string;
  readonly intent: string;
  readonly scope: readonly string[];
  readonly owner: OwnerRef;
  readonly replaces: readonly string[];
  readonly allowlist: readonly OwnerAllowEntry[];
  readonly why: string;
  readonly exclude?: readonly string[];
}
export interface OwnersManifest { readonly version: 1; readonly owners: readonly OwnerDeclaration[]; }
export interface OwnerLocation { readonly file: string; readonly line: number; }
export type OwnerIssueKind =
  | "missing-file" | "missing-export" | "ambiguous-export" | "unresolved-export"
  | "unresolved-signature" | "unresolved-replacement" | "stale-allowlist";
export interface OwnerIssue { readonly id: string; readonly kind: OwnerIssueKind; readonly message: string; }
export interface OwnerFacts {
  readonly evidence?: TypeScriptEvidence;
  readonly presentFiles?: readonly string[];
  readonly uncaptured?: readonly { readonly path: string; readonly kind: string; readonly reason: string }[];
  readonly limits?: readonly { readonly detail: string; readonly location?: { readonly file: string } }[];
}
export interface ReplacedTargetResolution {
  readonly targetKeys: ReadonlySet<string>;
  readonly targetLabels: ReadonlyMap<string, string>;
  readonly importSpecifiers: ReadonlySet<string>;
  readonly unresolved: readonly string[];
}
export interface OwnerVerification {
  readonly declaration: OwnerDeclaration;
  readonly status: "ok" | "missing" | "ambiguous" | "unresolved";
  readonly signature?: string;
  readonly example?: OwnerLocation;
  readonly targetKeys: readonly string[];
  readonly issues: readonly OwnerIssue[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (value: unknown, label: string): string => {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Invalid arch-owners manifest: ${label} must be a non-empty string.`);
  }
  const trimmed = value.trim();
  if (trimmed.includes("<!--") || trimmed.includes(OWNERS_START) || trimmed.includes(OWNERS_END)) {
    throw new Error(`Invalid arch-owners manifest: ${label} must not contain HTML comment openers ("<!--") or archlens owner markers.`);
  }
  return trimmed;
};
const manifestPath = (value: unknown, label: string): string => {
  const trimmed = nonEmpty(value, label);
  if (
    trimmed.includes("\\") ||
    trimmed.startsWith("/") ||
    /^[A-Za-z]:/u.test(trimmed) ||
    trimmed.split("/").some((segment) => segment === "." || segment === "..")
  ) {
    throw new Error(`Invalid arch-owners manifest: ${label} must be a canonical relative path without "\\", absolute prefix, ".", or ".." segments: ${trimmed}.`);
  }
  return trimmed;
};
const strArray = (value: unknown, label: string, min: number, parse: (item: unknown, itemLabel: string) => string = nonEmpty): string[] => {
  if (!Array.isArray(value) || value.length < min) {
    throw new Error(`Invalid arch-owners manifest: ${label} must be an array with at least ${String(min)} item(s).`);
  }
  return value.map((item, i) => parse(item, `${label}[${String(i)}]`));
};

export const declKey = (ref: Pick<DeclRef, "file" | "kind" | "qualifiedName" | "start">): string =>
  `${ref.file}\0${ref.kind}\0${ref.qualifiedName}\0${String(ref.start)}`;
export const isImportSpecifier = (call: string): boolean => call.includes("/") || call.includes(":");
export const isDeclarationFile = (filePath: string): boolean => /\.d\.[cm]?ts$/u.test(filePath);
export const isBuildOutputFile = (filePath: string): boolean => /(?:^|\/)(?:dist|target|node_modules)\//u.test(filePath);
export const isTestOrStoryFile = (filePath: string): boolean =>
  /(?:^|\/)(?:tests?|examples)\//u.test(filePath) || /\.(?:test|spec|stories|fixture)\.[^/]+$/u.test(filePath);

export const matchesOwnerScope = (filePath: string, entry: OwnerDeclaration): boolean =>
  !isTestOrStoryFile(filePath) && !isDeclarationFile(filePath) && !isBuildOutputFile(filePath) &&
  !entry.exclude?.some((glob) => globRegex(glob).test(filePath)) &&
  entry.scope.some((glob) => globRegex(glob).test(filePath));

export const parseOwnersManifest = (raw: string, source = "arch-owners.json"): OwnersManifest => {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch (error) { throw new Error(`Invalid ${source}: ${(error as Error).message}`); }
  if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.owners)) {
    throw new Error(`Invalid ${source}: expected { version: 1, owners: [...] }.`);
  }
  const ids = new Set<string>();
  const owners = parsed.owners.map((entry, index): OwnerDeclaration => {
    const label = `owners[${String(index)}]`;
    if (!isRecord(entry) || !isRecord(entry.owner)) {
      throw new Error(`Invalid ${source}: ${label} must declare an owner object { file, export }.`);
    }
    const id = nonEmpty(entry.id, `${label}.id`);
    if (ids.has(id)) throw new Error(`Invalid ${source}: duplicate owner id "${id}".`);
    ids.add(id);
    const allowlistRaw = entry.allowlist ?? [];
    if (!Array.isArray(allowlistRaw)) throw new Error(`Invalid ${source}: ${label}.allowlist must be an array.`);
    const allowlist = allowlistRaw.map((item, j): OwnerAllowEntry => {
      if (!isRecord(item)) throw new Error(`Invalid ${source}: ${label}.allowlist[${String(j)}] must be an object.`);
      return {
        file: manifestPath(item.file, `${label}.allowlist[${String(j)}].file`),
        reason: nonEmpty(item.reason, `${label}.allowlist[${String(j)}].reason`),
      };
    });
    const exclude = entry.exclude === undefined ? undefined : strArray(entry.exclude, `${label}.exclude`, 0, manifestPath);
    return {
      id,
      intent: nonEmpty(entry.intent, `${label}.intent`),
      scope: strArray(entry.scope, `${label}.scope`, 1, manifestPath),
      owner: { file: manifestPath(entry.owner.file, `${label}.owner.file`), export: nonEmpty(entry.owner.export, `${label}.owner.export`) },
      replaces: strArray(entry.replaces, `${label}.replaces`, 1),
      allowlist,
      why: nonEmpty(entry.why, `${label}.why`),
      ...(exclude === undefined ? {} : { exclude }),
    };
  });
  return { version: 1, owners };
};

export const governedFolders = (manifest: OwnersManifest): string[] => {
  const folders = new Set<string>();
  for (const entry of manifest.owners) for (const pattern of entry.scope) folders.add(literalDirectoryPrefix(pattern) || ".");
  return [...folders].sort();
};

export const managedArchLensFolders = (files: Readonly<Record<string, string>>): string[] =>
  Object.entries(files)
    .filter(([p, text]) => (p === "ARCHLENS.md" || p.endsWith("/ARCHLENS.md")) && (text.includes(OWNERS_START) || text.includes(OWNERS_END)))
    .map(([p]) => p === "ARCHLENS.md" ? "." : p.slice(0, -"/ARCHLENS.md".length))
    .sort();

const formatOwnerSignature = (name: string, kind: DeclRef["kind"], raw: string): string => {
  const compact = raw.replace(/\s+/gu, " ").trim();
  if (compact.startsWith("(") || compact.startsWith("<")) return `${name}: ${compact}`;
  if (kind === "function" || kind === "class" || kind === "interface" || kind === "type" || kind === "enum") return compact;
  return compact.startsWith(`${name}:`) || compact.startsWith(`${kind} ${name}`) ? compact : `${name}: ${compact}`;
};

/** Resolve each `replaces` entry strictly from declaration or resolved call facts; never guess. */
export const resolveReplacedTargets = (evidence: TypeScriptEvidence, entry: OwnerDeclaration): ReplacedTargetResolution => {
  const targetKeys = new Set<string>();
  const targetLabels = new Map<string, string>();
  const importSpecifiers = new Set<string>();
  const unresolved: string[] = [];
  for (const spec of entry.replaces) {
    if (isImportSpecifier(spec)) { importSpecifiers.add(spec); continue; }
    const dotted = spec.includes(".");
    const declHits = evidence.declarations.filter(({ ref }) => dotted ? ref.qualifiedName === spec : ref.name === spec && ref.qualifiedName === spec);
    if (declHits.length === 1) {
      const key = declKey(declHits[0]!.ref);
      targetKeys.add(key); targetLabels.set(key, spec); continue;
    }
    if (declHits.length > 1) { unresolved.push(spec); continue; }
    const siteTargets = new Map<string, DeclRef>();
    for (const site of evidence.symbolSites) {
      if ((site.kind !== "call" && site.kind !== "construct") || !site.target || site.reason) continue;
      if (site.operand === spec || (dotted && site.operand.endsWith(`.${spec}`))) siteTargets.set(declKey(site.target), site.target);
    }
    if (siteTargets.size === 1) {
      const [key] = siteTargets.keys();
      targetKeys.add(key!); targetLabels.set(key!, spec); continue;
    }
    unresolved.push(spec);
  }
  return { targetKeys, targetLabels, importSpecifiers, unresolved };
};

const findProductionCaller = (evidence: TypeScriptEvidence, targetKeys: ReadonlySet<string>, entry: OwnerDeclaration): OwnerLocation | undefined => {
  const first = evidence.symbolSites
    .filter((s) =>
      (s.kind === "call" || s.kind === "construct" || s.kind === "jsx") && !s.reason && s.target !== undefined &&
      targetKeys.has(declKey(s.target)) && s.span.file !== entry.owner.file &&
      !isTestOrStoryFile(s.span.file) && !isDeclarationFile(s.span.file) && !isBuildOutputFile(s.span.file))
    .sort((a, b) =>
      Number(matchesOwnerScope(b.span.file, entry)) - Number(matchesOwnerScope(a.span.file, entry)) ||
      a.span.file.localeCompare(b.span.file) || a.span.line - b.span.line || a.span.column - b.span.column)[0];
  return first === undefined ? undefined : { file: first.span.file, line: first.span.line };
};

const verifyAllowlist = (
  evidence: TypeScriptEvidence, declaration: OwnerDeclaration, replaced: ReplacedTargetResolution,
  moduleByFile: ReadonlyMap<string, unknown>, presentSet: ReadonlySet<string>, uncapturedSet: ReadonlySet<string>, issues: OwnerIssue[],
): void => {
  for (const spec of replaced.unresolved) {
    issues.push({ id: declaration.id, kind: "unresolved-replacement", message: `Replaced call ${spec} could not be resolved uniquely from facts.` });
  }
  for (const allow of declaration.allowlist) {
    if (!moduleByFile.has(allow.file)) {
      const missing = !presentSet.has(allow.file) && !uncapturedSet.has(allow.file);
      issues.push({
        id: declaration.id, kind: missing ? "stale-allowlist" : "unresolved-export",
        message: missing ? `Allowlisted file ${allow.file} does not exist.` : `Allowlisted file ${allow.file} has no resolved TypeScript facts.`,
      });
      continue;
    }
    if (replaced.targetKeys.size === 0 && replaced.importSpecifiers.size === 0) continue;
    const callsReplaced = evidence.symbolSites.some((s) =>
      s.span.file === allow.file && (s.kind === "call" || s.kind === "construct") && s.target !== undefined && replaced.targetKeys.has(declKey(s.target)));
    const importsReplaced = evidence.moduleSites.some((s) =>
      s.span.file === allow.file && s.specifier !== undefined && replaced.importSpecifiers.has(s.specifier));
    if (!callsReplaced && !importsReplaced) {
      issues.push({ id: declaration.id, kind: "stale-allowlist", message: `Allowlisted file ${allow.file} no longer calls ${declaration.replaces.join(" / ")}.` });
    }
  }
};

export const verifyOwners = (facts: OwnerFacts, manifest: OwnersManifest): OwnerVerification[] => {
  const evidence = facts.evidence;
  const moduleByFile = new Map((evidence?.modules ?? []).map((mod) => [mod.file, mod]));
  const presentSet = new Set(facts.presentFiles ?? []);
  const uncapturedSet = new Set((facts.uncaptured ?? []).map((entry) => entry.path));
  return manifest.owners.map((declaration): OwnerVerification => {
    const issues: OwnerIssue[] = [];
    let status: OwnerVerification["status"] = "ok";
    let signature: string | undefined;
    const ownerTargetKeys: string[] = [];
    const ownerModule = moduleByFile.get(declaration.owner.file);
    if (evidence === undefined) {
      status = "unresolved";
      issues.push({ id: declaration.id, kind: "unresolved-export", message: `No resolved TypeScript facts available to verify ${declaration.owner.file}#${declaration.owner.export}.` });
    } else if (ownerModule === undefined) {
      const unresolved = presentSet.has(declaration.owner.file) || uncapturedSet.has(declaration.owner.file);
      status = unresolved ? "unresolved" : "missing";
      issues.push({
        id: declaration.id, kind: unresolved ? "unresolved-export" : "missing-file",
        message: unresolved ? `Owner file ${declaration.owner.file} has no resolved TypeScript facts.` : `Owner file ${declaration.owner.file} does not exist.`,
      });
    } else {
      const matching = ownerModule.exports.filter((exp) => exp.name === declaration.owner.export);
      if (matching.length === 0) {
        status = "missing";
        issues.push({ id: declaration.id, kind: "missing-export", message: `Export ${declaration.owner.export} not found in ${declaration.owner.file}.` });
      } else {
        const resolved = matching.filter((exp): exp is typeof exp & { readonly target: DeclRef } => exp.target !== undefined);
        const uniqueKeys = [...new Set(resolved.map((exp) => declKey(exp.target)))];
        if (uniqueKeys.length === 0) {
          status = "unresolved";
          issues.push({ id: declaration.id, kind: "unresolved-export", message: `Export ${declaration.owner.export} in ${declaration.owner.file} is unresolved: ${matching[0]!.signatureEvidence?.detail ?? "no target."}` });
        } else if (uniqueKeys.length > 1) {
          status = "ambiguous";
          issues.push({ id: declaration.id, kind: "ambiguous-export", message: `Export ${declaration.owner.export} matches ${String(uniqueKeys.length)} declarations in ${declaration.owner.file}.` });
        } else {
          ownerTargetKeys.push(uniqueKeys[0]!);
          const withSig = resolved.find((exp) => exp.signature !== null && exp.signatureEvidence?.status !== "unavailable");
          if (withSig !== undefined) signature = formatOwnerSignature(declaration.owner.export, withSig.target.kind, withSig.signature!);
          else {
            status = "unresolved";
            issues.push({ id: declaration.id, kind: "unresolved-signature", message: `Signature for ${declaration.owner.export} in ${declaration.owner.file} is unavailable.` });
          }
        }
      }
    }
    const example = evidence !== undefined && ownerTargetKeys.length > 0 ? findProductionCaller(evidence, new Set(ownerTargetKeys), declaration) : undefined;
    if (evidence !== undefined) verifyAllowlist(evidence, declaration, resolveReplacedTargets(evidence, declaration), moduleByFile, presentSet, uncapturedSet, issues);
    return { declaration, status, signature, example, targetKeys: ownerTargetKeys, issues };
  });
};
