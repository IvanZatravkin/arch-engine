/** Purpose: Build fact-backed advisory scoped-bypass and test-only-export findings, and emit ESLint flat-config snippets from `arch-owners.json`. */
import { finding, type ArchitectureFinding } from "../core";

import {
  declKey,
  isBuildOutputFile,
  isDeclarationFile,
  isImportSpecifier,
  isTestOrStoryFile,
  matchesOwnerScope,
  resolveReplacedTargets,
  type OwnerDeclaration,
  type OwnerFacts,
  type OwnerVerification,
  type OwnersManifest,
} from "./owners";

export interface ScopedBypassOptions {
  readonly changedFiles?: readonly string[];
  readonly verifications?: readonly OwnerVerification[];
}

interface GroupedBypass {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly label: string;
  readonly ids: Set<string>;
  readonly owners: Set<string>;
  readonly whys: Set<string>;
  readonly hints: Set<string>;
}

export const scopedBypassFindings = (
  manifest: OwnersManifest,
  facts: OwnerFacts,
  options: ScopedBypassOptions = {},
): ArchitectureFinding[] => {
  const evidence = facts.evidence;
  if (evidence === undefined) return [];
  const byId = new Map((options.verifications ?? []).map((item) => [item.declaration.id, item]));
  const changed = options.changedFiles === undefined ? undefined : new Set(options.changedFiles);
  const grouped = new Map<string, GroupedBypass>();
  const record = (entry: OwnerDeclaration, file: string, line: number, column: number, key: string, label: string): void => {
    const example = byId.get(entry.id)?.example;
    const hint = `${entry.owner.export}() from ${entry.owner.file}${example === undefined ? "" : ` (example: ${example.file}:${String(example.line)})`}`;
    const siteKey = `${file}\0${String(line)}\0${String(column)}\0${key}`;
    const existing = grouped.get(siteKey) ?? {
      file, line, column, label,
      ids: new Set(), owners: new Set(), whys: new Set(), hints: new Set(),
    };
    existing.ids.add(entry.id);
    existing.owners.add(`${entry.owner.export}()`);
    existing.whys.add(entry.why);
    existing.hints.add(hint);
    grouped.set(siteKey, existing);
  };
  for (const entry of manifest.owners) {
    const allowed = new Set([entry.owner.file, ...entry.allowlist.map((item) => item.file)]);
    const resolved = resolveReplacedTargets(evidence, entry);
    for (const site of evidence.symbolSites) {
      if (site.kind !== "call" && site.kind !== "construct") continue;
      if (site.target === undefined || site.reason !== undefined) continue;
      const key = declKey(site.target);
      if (!resolved.targetKeys.has(key)) continue;
      const file = site.span.file;
      if ((changed !== undefined && !changed.has(file)) || allowed.has(file) || !matchesOwnerScope(file, entry)) continue;
      record(entry, file, site.span.line, site.span.column, key, resolved.targetLabels.get(key) ?? site.target.qualifiedName);
    }
    if (resolved.importSpecifiers.size === 0) continue;
    for (const site of evidence.moduleSites) {
      if (site.kind !== "import" && site.kind !== "reexport") continue;
      if (site.specifier === undefined || !resolved.importSpecifiers.has(site.specifier)) continue;
      const file = site.span.file;
      if ((changed !== undefined && !changed.has(file)) || allowed.has(file) || !matchesOwnerScope(file, entry)) continue;
      record(entry, file, site.span.line, site.span.column, `import\0${site.specifier}`, site.specifier);
    }
  }
  return [...grouped.values()]
    .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column)
    .map((hit) => finding(
      `scoped-bypass:${[...hit.ids].join("+")}`,
      hit.file,
      `Direct call to ${hit.label}() bypasses ${[...hit.owners].join(" / ")}.`,
      [...hit.whys].join(" "),
      `Use ${[...hit.hints].join(" or ")}, or add this file to the allowlist with a reason.`,
      hit.line,
      hit.column,
    ));
};

export interface TestOnlyExportOptions {
  readonly changedFiles?: readonly string[];
  readonly isEntry?: (filePath: string) => boolean;
  readonly isExcludedProd?: (filePath: string) => boolean;
}

const defaultIsEntry = (filePath: string): boolean =>
  /^src\/[^/]+\/index\.[cm]?[jt]s$/u.test(filePath) || filePath === "src/core/index.ts";

const defaultIsExcludedProd = (filePath: string): boolean => filePath.startsWith("src/testing/");

export const testOnlyExportFindings = (
  facts: OwnerFacts,
  options: TestOnlyExportOptions = {},
): ArchitectureFinding[] => {
  const evidence = facts.evidence;
  if (evidence === undefined) return [];
  const isEntry = options.isEntry ?? defaultIsEntry;
  const isExcludedProd = options.isExcludedProd ?? defaultIsExcludedProd;
  const changed = options.changedFiles === undefined ? undefined : new Set(options.changedFiles);
  const prodReferenced = new Set<string>();
  const testReferenced = new Map<string, Set<string>>();
  for (const mod of evidence.modules) {
    if (isTestOrStoryFile(mod.file) || isDeclarationFile(mod.file) || isBuildOutputFile(mod.file)) continue;
    for (const exp of mod.exports) {
      if (exp.target !== undefined && exp.target.file !== mod.file) prodReferenced.add(declKey(exp.target));
    }
  }
  for (const site of evidence.symbolSites) {
    if (site.target === undefined) continue;
    const key = declKey(site.target);
    const file = site.span.file;
    if (isTestOrStoryFile(file)) {
      const files = testReferenced.get(key) ?? new Set<string>();
      files.add(file);
      testReferenced.set(key, files);
      continue;
    }
    if (isDeclarationFile(file) || isBuildOutputFile(file) || isExcludedProd(file)) continue;
    if (site.owner !== undefined && declKey(site.owner) === key) continue;
    prodReferenced.add(key);
  }
  const findings: ArchitectureFinding[] = [];
  const sortedModules = [...evidence.modules].sort((a, b) => a.file.localeCompare(b.file));
  for (const mod of sortedModules) {
    if (!mod.file.startsWith("src/") || isTestOrStoryFile(mod.file) || isDeclarationFile(mod.file) || isBuildOutputFile(mod.file)) continue;
    if (isExcludedProd(mod.file) || isEntry(mod.file)) continue;
    if (changed !== undefined && !changed.has(mod.file)) continue;
    const seen = new Set<string>();
    for (const exp of mod.exports) {
      if (exp.typeOnly || exp.target === undefined || exp.target.file !== mod.file) continue;
      const key = declKey(exp.target);
      if (seen.has(key)) continue;
      seen.add(key);
      if (prodReferenced.has(key)) continue;
      const testHits = [...(testReferenced.get(key) ?? [])].sort();
      if (testHits.length === 0) continue;
      findings.push(finding(
        "test-only-export",
        mod.file,
        `Export \`${exp.name}\` has no resolved production reference in the captured tree; only tests or stories reference it (${String(testHits.length)} file(s), e.g. ${testHits[0]!}).`,
        "Tests can keep retired code looking alive after production callers move on, though uncaptured or dynamic callers are not visible here.",
        `Check external, dynamic, or uncaptured callers first; if unused in production, remove \`${exp.name}\` and migrate its tests, or keep it as an intentional contract.`,
        exp.location?.line ?? 1,
        exp.location?.column ?? 1,
      ));
    }
  }
  return findings;
};

export interface EslintFlatConfigBlock {
  readonly files: readonly string[];
  readonly ignores: readonly string[];
  readonly rules: Readonly<Record<string, readonly unknown[]>>;
}

const selectorForCall = (call: string): string => {
  const parts = call.split(".");
  if (parts.length === 2) {
    const [objectName, propertyName] = parts;
    return `CallExpression[callee.type="MemberExpression"][callee.object.name="${objectName}"][callee.property.name="${propertyName}"]`;
  }
  return `CallExpression[callee.type="Identifier"][callee.name="${call}"]`;
};

const groupKey = (entry: OwnerDeclaration, ignores: readonly string[]): string =>
  JSON.stringify({ files: [...entry.scope].sort(), ignores: [...ignores].sort() });

/** Emit ESLint flat-config overrides (`no-restricted-syntax` / `no-restricted-imports`), merging overlapping scopes so rules do not clobber each other. */
export const eslintOwnersConfig = (manifest: OwnersManifest): EslintFlatConfigBlock[] => {
  const groups = new Map<string, {
    files: string[];
    ignores: string[];
    syntax: Map<string, { owners: Set<string>; files: Set<string>; whys: Set<string> }>;
    imports: Map<string, { owners: Set<string>; files: Set<string>; whys: Set<string> }>;
  }>();
  for (const entry of manifest.owners) {
    const ignores = [
      entry.owner.file,
      ...entry.allowlist.map((item) => item.file),
      "**/*.test.*", "**/*.spec.*", "**/*.stories.*", "**/*.fixture.*",
      ...(entry.exclude ?? []),
    ];
    const key = groupKey(entry, ignores);
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        files: [...entry.scope],
        ignores: [...new Set(ignores)],
        syntax: new Map(),
        imports: new Map(),
      };
      groups.set(key, group);
    }
    for (const call of entry.replaces) {
      const bucket = isImportSpecifier(call) ? group.imports : group.syntax;
      const existing = bucket.get(call) ?? { owners: new Set(), files: new Set(), whys: new Set() };
      existing.owners.add(entry.owner.export);
      existing.files.add(entry.owner.file);
      existing.whys.add(entry.why);
      bucket.set(call, existing);
    }
  }
  const blocks: EslintFlatConfigBlock[] = [];
  for (const group of groups.values()) {
    const rules: Record<string, readonly unknown[]> = {};
    if (group.syntax.size > 0) {
      rules["no-restricted-syntax"] = ["warn", ...[...group.syntax.entries()].map(([call, info]) => ({
        selector: selectorForCall(call),
        message: `Use ${[...info.owners].join(" / ")} (${[...info.files].join(", ")}) instead of ${call}(). ${[...info.whys].join(" ")}`,
      }))];
    }
    if (group.imports.size > 0) {
      rules["no-restricted-imports"] = ["warn", {
        paths: [...group.imports.entries()].map(([name, info]) => ({
          name,
          message: `Use ${[...info.owners].join(" / ")} (${[...info.files].join(", ")}) instead of ${name}. ${[...info.whys].join(" ")}`,
        })),
      }];
    }
    blocks.push({ files: group.files, ignores: group.ignores, rules });
  }
  return blocks;
};

export const emitEslintOwnersConfig = (manifest: OwnersManifest): string =>
  "// Generated by `arch-engine owners --eslint` from arch-owners.json.\n" +
  "// Matches syntax only: selectors hard-code receiver/function names and can miss aliased receivers.\n" +
  "// Include outside `--max-warnings 0` gates if you want non-blocking advisory warnings.\n" +
  `module.exports = ${JSON.stringify(eslintOwnersConfig(manifest), null, 2)};\n`;
