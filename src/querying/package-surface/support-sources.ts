import path from "node:path";

import type { SnapshotFileSystem } from "../../snapshot";

import type { PackageSurfaceQueryConfig } from "./types";

const relative = (value: string): string => value.replaceAll("\\", "/");
const declarationExtensions = [".d.ts", ".d.mts", ".d.cts"];
const nodeModulesSegment = /(?:^|\/)node_modules(?:\/|$)/u;

const targetsOf = (value: unknown): string[] => {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(targetsOf);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(targetsOf);
  return [];
};

const declarationCandidates = (authored: string): string[] => {
  const stem = authored.replace(/(?:\.d)?\.[cm]?[jt]sx?$/u, "");
  return [stem, `${stem}/index`].flatMap((base) => declarationExtensions.map((extension) => `${base}${extension}`));
};

const wildcardMatchers = (authored: string): RegExp[] => {
  const patterns = declarationExtensions.some((extension) => authored.endsWith(extension))
    ? [authored]
    : declarationCandidates(authored);
  return patterns.map((pattern) => {
    const source = pattern
      .split("*")
      .map((part) => part.replace(/[|\\{}()[\]^$+?.]/gu, "\\$&"))
      .join(".*");
    return new RegExp(`^${source}$`, "u");
  });
};

export const packageSupportSources = (config: PackageSurfaceQueryConfig, files: SnapshotFileSystem): readonly string[] => {
  const manifest = path.posix.normalize(relative(config.manifestPath ?? "package.json"));
  const text = files.text(manifest);
  if (text === undefined) return [];
  let value: unknown;
  try { value = JSON.parse(text); } catch { return []; }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  const record = value as Record<string, unknown>;
  const entryTargets = record.exports === undefined
    ? [record.types, record.typings, record.main, record.module, ...(typeof record.browser === "string" ? [record.browser] : [])]
      .filter((target): target is string => typeof target === "string")
    : targetsOf(record.exports);
  const declarations = [
    ...entryTargets,
    ...(record.exports === undefined && record.main === undefined ? ["index.js"] : []),
    ...targetsOf(record.typesVersions),
  ];
  const packageRoot = path.posix.dirname(manifest) === "." ? "" : path.posix.dirname(manifest);
  const root = path.posix.normalize(path.posix.join(packageRoot, relative(config.authoredRoot)));
  const selected = new Set<string>();
  const capturedFiles = files.listFiles().filter((file) => files.text(file) !== undefined && !nodeModulesSegment.test(file));
  for (const target of declarations) {
    if (/^(?:[A-Za-z]:[\\/]|\\\\|\/)/u.test(target)) continue;
    const normalized = path.posix.normalize(target.replaceAll("\\", "/").replace(/^\.\//u, ""));
    if (normalized === ".." || normalized.startsWith("../")) continue;
    const authored = path.posix.join(root, normalized);
    if (authored.includes("*")) {
      const matchers = wildcardMatchers(authored);
      for (const file of capturedFiles) if (matchers.some((matcher) => matcher.test(file))) selected.add(file);
      continue;
    }
    const found = declarationCandidates(authored).find((candidate) => files.text(candidate) !== undefined);
    if (found !== undefined) selected.add(found);
  }
  return [...selected].sort();
};
