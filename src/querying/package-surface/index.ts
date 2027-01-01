/** Purpose: Collect captured TypeScript package-entry and exported-symbol facts. */
import path from "node:path";

import * as ts from "typescript7/ast";
import { hostForSession, requireQuerySession } from "../ts7-session";
import { packageBindings } from "./bindings";
import { engineExtension } from "../../engine/extensions";
import { packageSupportSources } from "./support-sources";
import { normalisePackageSurface } from "./normalise";
import { collectPackageDeclarations } from "./exports";
import { inspectExportSurface } from "./export-resolution";

import type { FactKey, FactQuery, QueryContext } from "../index";

import type { PackageEntryFact, PackageSurfaceFacts, PackageSurfaceQueryConfig } from "./types";

export type { PackageAliasFact, PackageDeclarationFact, PackageEntryFact, PackageEntryState, PackageLocation, PackageSurfaceFacts, PackageSurfaceQueryConfig } from "./types";

export const packageSurfaceFactsKey: FactKey<PackageSurfaceFacts> = { id: "package-surface" };

const relative = (value: string): string => value.replaceAll("\\", "/");
const positionOf = (source: ts.SourceFile, node: ts.Node): { column: number; endColumn: number; endLine: number; line: number } => {
  const { character, line } = source.getLineAndCharacterOfPosition(node.getStart(source));
  const end = source.getLineAndCharacterOfPosition(node.getEnd());
  return { column: character + 1, endColumn: end.character + 1, endLine: end.line + 1, line: line + 1 };
};
const propertyOf = (node: ts.Node, name: string): ts.PropertyAssignment | undefined =>
  ts.isObjectLiteralExpression(node)
    ? node.properties.find((item): item is ts.PropertyAssignment => ts.isPropertyAssignment(item) &&
      ts.isStringLiteralLikeNode(item.name) && item.name.text === name)
    : undefined;
const stringOf = (node: ts.Node | undefined): string | undefined =>
  node !== undefined && ts.isStringLiteralLikeNode(node) ? node.text : undefined;
const dataExtensions = new Set([".css", ".gif", ".jpeg", ".jpg", ".json", ".less", ".otf", ".png", ".scss", ".svg", ".ttf", ".wasm", ".webp", ".woff", ".woff2"]);
const isDataTarget = (target: string): boolean => dataExtensions.has(path.posix.extname(target).toLowerCase());

const omittedCandidate = (candidate: string, omitted: { readonly kind: string; readonly path: string }): boolean => {
  const omittedPath = path.posix.normalize(relative(omitted.path)).replace(/\/$/u, "");
  return omitted.kind === "directory"
    ? candidate === omittedPath || candidate.startsWith(`${omittedPath}/`)
    : candidate === omittedPath;
};

const makeEntry = (
  context: QueryContext,
  source: ts.SourceFile,
  manifest: string,
  authoredRoot: string,
  field: string,
  subpath: string,
  conditionPath: readonly string[],
  targetNode: ts.Node,
  target: string | undefined,
  arrayOrdinals: readonly number[],
): PackageEntryFact => {
  const location = positionOf(source, targetNode);
  if (target === undefined) return { ...location, arrayOrdinals, conditionPath, field, module: undefined, state: "blocked", subpath, target };
  if (target.includes("*") || subpath.includes("*")) return { ...location, arrayOrdinals, conditionPath, field, module: undefined, state: "pattern", subpath, target };
  if (/^(?:[A-Za-z]:[\\/]|\\\\|\/)/u.test(target))
    return { ...location, arrayOrdinals, conditionPath, field, module: undefined, state: "escape", subpath, target };
  const normalized = path.posix.normalize(target.replaceAll("\\", "/").replace(/^\.\//u, ""));
  if (normalized === ".." || normalized.startsWith("../"))
    return { ...location, arrayOrdinals, conditionPath, field, module: undefined, state: "escape", subpath, target };
  const packageRoot = path.posix.dirname(manifest) === "." ? "" : path.posix.dirname(manifest);
  const authored = path.posix.normalize(path.posix.join(packageRoot, authoredRoot, normalized));
  const stem = authored.replace(/(?:\.d)?\.[cm]?[jt]sx?$/u, "");
  const host = hostForSession(requireQuerySession(context));
  const candidates = [stem, `${stem}/index`].flatMap((base) =>
    [".ts", ".tsx", ".mts", ".cts", ".d.ts", ".d.mts", ".d.cts", ".js", ".jsx", ".mjs", ".cjs"]
      .map((extension) => `${base}${extension}`));
  const selectedIndex = candidates.findIndex((candidate) => host.syntaxFor(candidate) !== undefined);
  const omittedIndex = candidates.findIndex((candidate) => context.files.provenance.limits.some((limit) => omittedCandidate(candidate, limit)));
  if (omittedIndex !== -1 && (selectedIndex === -1 || omittedIndex <= selectedIndex))
    return { ...location, arrayOrdinals, conditionPath, field, module: undefined, state: "unknown", subpath, target };
  const selected = selectedIndex === -1 ? undefined : candidates[selectedIndex];
  if (selected !== undefined)
    return { ...location, arrayOrdinals, conditionPath, field, module: selected, state: /\.[cm]?jsx?$/u.test(selected) ? "javascript-only" : "resolved", subpath, target };
  const omitted = omittedIndex !== -1;
  return { ...location, arrayOrdinals, conditionPath, field, module: undefined, state: omitted ? "unknown" : "missing", subpath, target };
};

const addTargets = (
  context: QueryContext,
  manifest: string,
  authoredRoot: string,
  source: ts.SourceFile,
  value: ts.Node,
  field: string,
  subpath: string,
  conditionPath: readonly string[],
  entries: PackageEntryFact[],
  arrayOrdinals: readonly number[] = [],
): void => {
  if (value.kind === ts.SyntaxKind.NullKeyword) {
    entries.push(makeEntry(context, source, manifest, authoredRoot, field, subpath, conditionPath, value, undefined, arrayOrdinals));
  } else if (ts.isArrayLiteralExpression(value)) {
    value.elements.forEach((item, index) => addTargets(context, manifest, authoredRoot, source, item, field, subpath, conditionPath, entries, [...arrayOrdinals, index]));
  } else if (ts.isObjectLiteralExpression(value)) {
    for (const item of value.properties) {
      if (!ts.isPropertyAssignment(item) || !ts.isStringLiteral(item.name)) continue;
      const name = item.name.text;
      if (field === "exports" && name.startsWith("."))
        addTargets(context, manifest, authoredRoot, source, item.initializer, field, name, conditionPath, entries, arrayOrdinals);
      else addTargets(context, manifest, authoredRoot, source, item.initializer, field, subpath, [...conditionPath, name], entries, arrayOrdinals);
    }
  } else {
    const target = stringOf(value);
    if (target === undefined) {
      entries.push({ ...positionOf(source, value), arrayOrdinals, conditionPath, field, module: undefined, state: "unknown", subpath, target: undefined });
      return;
    }
    if (isDataTarget(target)) return;
    entries.push(makeEntry(context, source, manifest, authoredRoot, field, subpath, conditionPath, value,
      target, arrayOrdinals));
  }
};

export const createPackageSurfaceQuery = (config: PackageSurfaceQueryConfig): FactQuery<PackageSurfaceFacts> => {
  const manifest = path.posix.normalize(relative(config.manifestPath ?? "package.json"));
  const authoredRoot = path.posix.normalize(relative(config.authoredRoot));
  if (manifest.trim().length === 0 || /^(?:[A-Za-z]:\/|\/\/)/u.test(manifest) || path.posix.isAbsolute(manifest) || manifest === ".." || manifest.startsWith("../"))
    throw new Error("Package manifest path must stay inside the captured root.");
  if (authoredRoot.trim().length === 0 || /^(?:[A-Za-z]:\/|\/\/)/u.test(authoredRoot) || path.posix.isAbsolute(authoredRoot) || authoredRoot === ".." || authoredRoot.startsWith("../"))
    throw new Error("Package authored root must stay inside the captured package.");
  return {
    cacheKey: JSON.stringify(["native-v1", manifest, authoredRoot]),
    captures: (filePath) => relative(filePath) === manifest,
    key: packageSurfaceFactsKey,
    collect(context) {
      const session = requireQuerySession(context);
      const text = context.files.text(manifest);
      if (text === undefined) {
        const uncaptured = context.files.provenance.limits.some(({ path: file }) => relative(file) === manifest);
        return [{ declarations: [], entries: [], manifest, packageName: undefined, state: uncaptured ? "uncaptured" : "missing" }];
      }
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { return [{ declarations: [], entries: [], manifest, packageName: undefined, state: "invalid" }]; }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        return [{ declarations: [], entries: [], manifest, packageName: undefined, state: "invalid" }];
      const lease = hostForSession(session).api.createSourceFile(context.files.absolute(manifest), text, {
        scriptKind: ts.ScriptKind.JSON,
      });
      const entries: PackageEntryFact[] = [];
      let packageName: string | undefined;
      try {
        const source = lease.sourceFile;
        const statement = source.statements[0];
        if (!statement || !ts.isExpressionStatement(statement) || !ts.isObjectLiteralExpression(statement.expression))
          return [{ declarations: [], entries: [], manifest, packageName: undefined, state: "invalid" }];
        const root = statement.expression;
        packageName = stringOf(propertyOf(root, "name")?.initializer);
        const exports = propertyOf(root, "exports");
        if (exports !== undefined) addTargets(context, manifest, authoredRoot, source, exports.initializer, "exports", ".", [], entries);
        else {
          for (const field of ["main", "module", "browser", "types", "typings"]) {
            const prop = propertyOf(root, field);
            if (prop !== undefined && !(field === "browser" && ts.isObjectLiteralExpression(prop.initializer)))
              addTargets(context, manifest, authoredRoot, source, prop.initializer, field, ".", [], entries);
          }
        }
        const versions = propertyOf(root, "typesVersions");
        if (versions !== undefined) {
          if (ts.isObjectLiteralExpression(versions.initializer)) {
            for (const version of versions.initializer.properties) {
              if (!ts.isPropertyAssignment(version) || !ts.isStringLiteral(version.name)) continue;
              const versionName = version.name.text;
              if (!ts.isObjectLiteralExpression(version.initializer)) {
                addTargets(context, manifest, authoredRoot, source, version.initializer, "typesVersions", ".", [versionName], entries);
                continue;
              }
              for (const pattern of version.initializer.properties) {
                if (!ts.isPropertyAssignment(pattern) || !ts.isStringLiteral(pattern.name)) continue;
                const patternName = pattern.name.text;
                const subpath = patternName.startsWith("./") ? patternName : `./${patternName}`;
                addTargets(context, manifest, authoredRoot, source, pattern.initializer, "typesVersions", subpath, [versionName], entries);
              }
            }
          } else addTargets(context, manifest, authoredRoot, source, versions.initializer, "typesVersions", ".", [], entries);
        }
        if (exports === undefined && propertyOf(root, "main") === undefined) {
          const implicit = makeEntry(context, source, manifest, authoredRoot, "index", ".", [], root, "index.js", []);
          const matching = entries.findIndex(({ conditionPath, module, state, subpath }) =>
            conditionPath.length === 0 && subpath === "." && state === "resolved" && module === implicit.module);
          if (matching >= 0 && implicit.module !== undefined) {
            const previous = entries[matching]!;
            entries[matching] = { ...previous, field: `${previous.field}, index`, target: `${previous.target}, index.js` };
          } else if (implicit.state === "resolved" || entries.length === 0) entries.push(implicit);
        }
      } finally {
        lease.dispose();
      }
      const bindings = packageBindings(session, context.rootDirectory, entries);
      const ambiguousExports: { filePath: string; name: string }[] = [];
      const coveredEntries = entries.map((entry): PackageEntryFact => {
        if (entry.state !== "resolved" || entry.module === undefined) return entry;
        const source = session.sourceFor(entry.module);
        if (source === undefined) return { ...entry, incomplete: ["The entry source was not registered"], relatedFiles: [entry.module] };
        const coverage = inspectExportSurface(source, bindings);
        ambiguousExports.push(...coverage.ambiguous);
        return {
          ...entry,
          ...(coverage.issues.length === 0 ? {} : { incomplete: coverage.issues }),
          relatedFiles: coverage.files,
        };
      });
      return [{
        declarations: collectPackageDeclarations(coveredEntries, context, bindings, ambiguousExports), entries: coveredEntries, manifest,
        packageName, state: "valid",
      }];
    },
  };
};

export const packageSurfaceExtension = (config: PackageSurfaceQueryConfig) => {
  const query = createPackageSurfaceQuery(config);
  return engineExtension(query, (facts, base) => normalisePackageSurface(facts[0], base),
    `package-surface-normalizer-v5:${query.cacheKey ?? ""}`, (files) => packageSupportSources(config, files));
};
export type { PackageSurfaceQueryConfig as PackageSurfaceConfig } from "./types";
