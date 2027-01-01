/** Purpose: Match explicit provider exclusions before enumeration and snapshot reads. */
import path from "node:path";

import { globRegex } from "../core/source-globs";

const normalizeRelative = (value: string): string =>
  path.posix.normalize(value.replace(/\\/gu, "/")).replace(/^\.\//u, "").replace(/\/+$/u, "");

const hasGlobTokens = (pattern: string): boolean => /[*?{]/u.test(pattern);

const compileExcludeMatcher = (patterns: readonly string[]): ((relativePath: string) => boolean) => {
  const normalized = patterns.map(normalizeRelative).filter((entry) => entry.length > 0 && entry !== ".");
  const matchers = normalized.map((entry) =>
    hasGlobTokens(entry)
      ? { kind: "glob" as const, regex: globRegex(entry) }
      : { kind: "prefix" as const, prefix: entry },
  );
  return (relativePath: string): boolean => {
    const clean = normalizeRelative(relativePath);
    if (clean === "." || clean === "") return false;
    return matchers.some((matcher) =>
      matcher.kind === "glob"
        ? matcher.regex.test(clean)
        : clean === matcher.prefix || clean.startsWith(`${matcher.prefix}/`),
    );
  };
};

export const isExcludedPath = (relativePath: string, excludePaths: readonly string[]): boolean =>
  excludePaths.length > 0 && compileExcludeMatcher(excludePaths)(relativePath);
