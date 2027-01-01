/** Purpose: Relate snapshot inventory gaps to the source paths a query could have read. */
import { directoryCouldMatchGlob, expandGlobBraces, globRegex, literalDirectoryPrefix } from "../core/source-globs";
import { allSourceExtensions } from "../languages";

import type { Limit } from "./schema";
import type { FilesArg, Step } from "./steps";
import type { Store } from "./store";

const GENERIC_SOURCE_EXTENSIONS = allSourceExtensions();
const extensionsFor = (store: Store, provider: string): readonly string[] => {
  const configured = [...new Set((store.sourceGlobs.get(provider) ?? []).flatMap((glob) =>
    (expandGlobBraces(glob) ?? [glob]).flatMap((expanded) => {
      const match = /\.([a-z\d]+)$/iu.exec(expanded);
      return match === null ? [] : [match[1]!];
    })))];
  return configured.length > 0 ? configured : GENERIC_SOURCE_EXTENSIONS;
};

const globsFor = (store: Store, provider: string): readonly string[] =>
  store.sourceGlobs.get(provider) ?? extensionsFor(store, provider).map((extension) => `**/*.${extension}`);

export const couldContainMatchingSource = (
  store: Store,
  directory: string,
  provider: string,
  _matches: (file: string) => boolean,
  queryGlob?: string | readonly string[],
): boolean => {
  const exclusions = store.excludedDirectories.get(provider) ?? [];
  const sourceGlobs = globsFor(store, provider);
  const queryGlobs = queryGlob === undefined ? ["**/*"] : Array.isArray(queryGlob) ? queryGlob : [queryGlob];
  return queryGlobs.some((entry) => sourceGlobs.some((sourceGlob) => directoryCouldMatchGlob(directory, exclusions, entry, sourceGlob)));
};

export const providerCouldMatchGlob = (store: Store, provider: string, glob: string): boolean => {
  const providerGlobs = globsFor(store, provider).flatMap((pattern) => expandGlobBraces(pattern) ?? [pattern]);
  const exclusions = store.excludedDirectories.get(provider) ?? [];
  return (expandGlobBraces(glob) ?? [glob]).some((queryPattern) => providerGlobs.some((providerPattern) => {
    if (!directoryCouldMatchGlob(literalDirectoryPrefix(providerPattern), exclusions, queryPattern)) return false;
    if (!/[*?{]/u.test(queryPattern)) return globRegex(providerPattern).test(queryPattern);
    const queryExtension = /\.([a-z\d]+)$/iu.exec(queryPattern)?.[1];
    const providerExtension = /\.([a-z\d]+)$/iu.exec(providerPattern)?.[1];
    return queryExtension === undefined || providerExtension === undefined ||
      globRegex(`**/*.${providerExtension}`).test(`__probe__.${queryExtension}`);
  }));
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
