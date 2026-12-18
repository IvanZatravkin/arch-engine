/** Purpose: Relate snapshot inventory gaps to the source paths a query could have read. */
import path from "node:path";

import { globRegex, isExcludedDirectory } from "../core/source-globs";
import { allSourceExtensions } from "../languages";

import type { Limit } from "./schema";
import type { FilesArg, Step } from "./steps";
import type { Store } from "./store";

const GENERIC_SOURCE_EXTENSIONS = allSourceExtensions();
const extensionsFor = (store: Store, provider: string): readonly string[] => {
  const configured = [...new Set((store.sourceGlobs.get(provider) ?? []).flatMap((glob) =>
    [...glob.matchAll(/\.([a-z\d]+)/giu)].flatMap((match) => match[1] === undefined ? [] : [match[1]])))];
  return configured.length > 0 ? configured : GENERIC_SOURCE_EXTENSIONS;
};

const globsFor = (store: Store, provider: string): readonly string[] =>
  store.sourceGlobs.get(provider) ?? extensionsFor(store, provider).map((extension) => `**/*.${extension}`);

const probePath = (directory: string, extension: string): string => path.posix.join(directory, `__uncaptured__.${extension}`);

export const couldContainMatchingSource = (
  store: Store,
  directory: string,
  provider: string,
  matches: (file: string) => boolean,
  queryGlob?: string | readonly string[],
): boolean => {
  const globs = globsFor(store, provider);
  const exclusions = store.excludedDirectories.get(provider) ?? [];
  const queryGlobs = queryGlob === undefined ? [] : Array.isArray(queryGlob) ? queryGlob : [queryGlob];
  return extensionsFor(store, provider).some((extension) => {
    const candidates = [probePath(directory, extension), probePath(path.posix.join(directory, "__uncaptured__"), extension)];
    for (const entry of queryGlobs) {
      const exact = !/[?*{]/u.test(entry);
      const queryCandidate = exact ? entry : entry.replace(/[?*]/gu, "x").replace(/\{([^,}]+)(?:,[^}]+)*\}/gu, "$1");
      if (queryCandidate === directory || queryCandidate.startsWith(`${directory}/`)) candidates.push(queryCandidate);
    }
    return candidates.some((file) => globs.some((glob) => globRegex(glob).test(file)) &&
      !isExcludedDirectory(path.posix.dirname(file), exclusions) && matches(file));
  });
};

export const providerCouldMatchGlob = (store: Store, provider: string, glob: string): boolean => {
  const providerGlobs = globsFor(store, provider);
  const query = globRegex(glob);
  const providerPatterns = providerGlobs.map(globRegex);
  const exclusions = store.excludedDirectories.get(provider) ?? [];
  const wildcard = glob.search(/[?*{]/u);
  const literal = wildcard < 0 ? "" : glob.slice(0, wildcard);
  const directory = wildcard < 0 ? undefined : literal.endsWith("/")
    ? literal.replace(/\/+$/u, "")
    : path.posix.dirname(literal || ".");
  const namePrefix = wildcard < 0 || literal.endsWith("/") ? "" : path.posix.basename(literal);
  return extensionsFor(store, provider).some((extension) => {
    const candidates = directory === undefined ? [glob] : [
      path.posix.join(directory, `${namePrefix}__uncaptured__.${extension}`),
      path.posix.join(directory, "__uncaptured__", `${namePrefix}source.${extension}`),
    ];
    return candidates.some((file) => query.test(file) && providerPatterns.some((pattern) => pattern.test(file)) &&
      !isExcludedDirectory(path.posix.dirname(file), exclusions));
  });
};

const captureLimits = (
  store: Store,
  providers: readonly string[],
  matches: (file: string) => boolean,
  queryGlob?: string | readonly string[],
): Limit[] => store.limits.flatMap((limit) => {
  const file = limit.location?.file;
  if (limit.kind !== "uncaptured" || limit.provider !== undefined || limit.targetFile !== undefined ||
    store.familiesOf(limit) !== undefined || file === undefined) return [];
  const affected = providers.filter((provider) => {
    if (limit.pathKind === "directory") return couldContainMatchingSource(store, file, provider, matches, queryGlob);
    if (!matches(file)) return false;
    return store.universe.get(provider)?.includes(file) === true;
  });
  return affected.map((provider) => ({ ...limit, provider }));
});

export interface FilesStepFilter {
  readonly globs?: readonly string[];
  readonly kind?: string;
  readonly crate?: string;
}

export const filesStepFilter = (step: Extract<Step, readonly ["files", ...unknown[]]>): FilesStepFilter => {
  const raw = step[1];
  if (typeof raw === "string") return { globs: [raw] };
  if (Array.isArray(raw)) return { globs: raw };
  const arg = (raw ?? {}) as FilesArg;
  return {
    ...(arg.crate === undefined ? {} : { crate: arg.crate }),
    ...(arg.glob === undefined ? {} : { globs: [arg.glob] }),
    ...(arg.kind === undefined ? {} : { kind: arg.kind }),
  };
};

/** Matches snapshot paths belonging to a `files(...)` step's glob and crate filters (ignoring `kind`). */
export const filesStepMatcher = (store: Store, step: Extract<Step, readonly ["files", ...unknown[]]>): ((file: string) => boolean) => {
  const filter = filesStepFilter(step);
  const patterns = filter.globs?.map(globRegex);
  const packages = filter.crate === undefined ? undefined : store.ofKind("package").filter(({ subkind }) => subkind === "crate");
  const crateOf = (file: string): string | undefined => packages?.filter(({ attrs }) => {
    const dir = typeof attrs?.directory === "string" ? attrs.directory : "";
    return dir === "" || file.startsWith(`${dir}/`);
  }).sort((left, right) => String(right.attrs?.directory ?? "").length - String(left.attrs?.directory ?? "").length)[0]?.name;
  return (file: string) => (patterns === undefined || patterns.some((pattern) => pattern.test(file))) &&
    (filter.crate === undefined || crateOf(file) === filter.crate ||
      ((file === "Cargo.toml" || file.endsWith("/Cargo.toml")) &&
        (file === "Cargo.toml" || file.split("/").at(-2) === filter.crate || file.split("/").at(-2) === filter.crate.replace(/_/gu, "-"))));
};

/** Capture gaps that could change the answer to this step. */
export const captureLimitsForStep = (
  store: Store,
  step: Step,
  index: number,
  providers: readonly string[],
  families: readonly string[],
): Limit[] => {
  if (index === 0 && step[0] === "files") {
    return captureLimits(store, providers, filesStepMatcher(store, step), filesStepFilter(step).globs);
  }
  if ((index === 0 && families.length > 0 && step[0] !== "extensions") || step[0] === "importedBy" || step[0] === "sources") {
    return captureLimits(store, providers, () => true);
  }
  return [];
};

/** Capture and repository inventory gaps relevant to the evaluated scope. */
export const isRelevantUncaptured = (
  store: Store,
  limit: Limit,
  touched: ReadonlySet<string>,
  scope: ReadonlySet<string>,
): boolean => {
  if (store.familiesOf(limit) !== undefined || limit.kind !== "uncaptured" || limit.targetFile !== undefined || limit.provider === undefined) return false;
  return touched.has(limit.provider) && (limit.location === undefined || scope.has(limit.location.file));
};

export const repositoryInventoryLimits = (store: Store, step: Step): Limit[] => {
  if (step[0] !== "repositoryFiles") return [];
  if (!store.hasRepositoryFiles) return [{ detail: "this run has no file listing, so repository files are unknown", kind: "not-collected", provider: "repository" }];
  const pattern = step[1] === undefined ? undefined : globRegex(step[1]);
  return store.limits.filter((limit) => limit.kind === "uncaptured" && limit.pathKind === "symlink" &&
    limit.location !== undefined && (pattern === undefined || pattern.test(limit.location.file)));
};
