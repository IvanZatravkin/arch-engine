/** Purpose: Run a step list over the store: the set after each step, its limits, and what an empty step would find unnarrowed. */
import { globRegex } from "../core/source-globs";

import { filesStepFilter, filesStepMatcher } from "./capture-limits";
import { QueryError } from "./errors";
import {
  IMPORTS, IMPORT_SITE_KINDS, TARGETS, consumerRelations, crateDependencies, follow, importFilter,
  importRelationsForSites, importSources, isReverseStep, modulesOf, ofKind, ordered, reachable,
  relationMatchesRole, siteMatches, targetsOf, walked,
} from "./evaluate-relations";
import { isDeclarationFile } from "./provider";
import { collectLimits, eligibleFor, familyProviders, stepLimits } from "./limits";
import { joinByKey, orderBy } from "./evaluate-cross-source";
import { MAX_PLACES, placeOf, relationKey, type Entity, type Limit, type Relation, type RelationKind, type StepCount, type Touched } from "./schema";
import { labelOf, type Step } from "./steps";
import type { Store } from "./store";

export interface Evaluation {
  readonly items: readonly Entity[];
  readonly limits: readonly Limit[];
  readonly steps: readonly Step[];
  readonly touched: Touched;
  readonly trace: readonly StepCount[];
  readonly selection?: readonly Entity[];
}

const apply = (store: Store, step: Step, input: readonly Entity[] | undefined): Entity[] => {
  const set = input ?? [];
  switch (step[0]) {
    case "files": {
      const filter = filesStepFilter(step as Extract<Step, readonly ["files", ...unknown[]]>);
      const patterns = filter.globs?.map(globRegex);
      const modules = input === undefined ? store.ofKind("module") : modulesOf(store, set);
      return ordered(modules.filter(({ attrs, location, subkind }) =>
        (patterns === undefined || patterns.some((pattern) => pattern.test(location.file))) &&
        (filter.kind === undefined || subkind === filter.kind) &&
        (filter.crate === undefined || (Array.isArray(attrs?.crate) ? attrs.crate.includes(filter.crate) : attrs?.crate === filter.crate))));
    }
    case "repositoryFiles": {
      const pattern = step[1] === undefined ? undefined : globRegex(step[1]);
      return ordered(store.repositoryFiles().filter(({ location }) => pattern === undefined || pattern.test(location.file)));
    }
    case "packages": {
      const arg = step[1] ?? {};
      const pattern = arg.glob === undefined ? undefined : globRegex(arg.glob);
      return ordered(ofKind(store, input, "package").filter(({ name, location, subkind }) =>
        (arg.kind === undefined || subkind === arg.kind) && (arg.name === undefined || name === arg.name) &&
        (pattern === undefined || pattern.test(location.file))));
    }
    case "declarations": {
      const arg = step[1] ?? {};
      return ordered(ofKind(store, input, "declaration").filter((entity) =>
        (arg.kind === undefined || entity.subkind === arg.kind) && (arg.name === undefined || entity.name === arg.name) &&
        (arg.qualifiedName === undefined || (entity.qualifiedName ?? entity.name) === arg.qualifiedName) &&
        (arg.exported === undefined || entity.exported === arg.exported)));
    }
    case "extensions":
      return ordered(ofKind(store, input, "extension").filter(({ name, subkind }) =>
        (step[1]?.name === undefined || name === step[1].name) && (step[1]?.kind === undefined || subkind === step[1].kind)));
    case "members":
      return ordered(ofKind(store, input, "member").filter(({ name }) => step[1]?.name === undefined || name === step[1].name));
    case "sites": {
      const arg = step[1] ?? {};
      return ordered(ofKind(store, input, "site").filter((site) =>
        siteMatches(site, arg) &&
        (arg.target === undefined || targetsOf(store, site, arg.target).length > 0)));
    }
    case "targets": return ordered(set.flatMap((entity) => [
      ...store.outgoing(entity.id, consumerRelations(step[1]?.kind)),
      ...(entity.kind === "site" && IMPORT_SITE_KINDS.has(entity.subkind)
        ? importRelationsForSites(store, [entity]).filter(({ kind }) => step[1]?.kind === undefined || kind === step[1].kind)
        : []),
    ].filter((relation) => relationMatchesRole(relation, step[1]?.role)).flatMap(({ to }) => store.get(to ?? "") ?? [])));
    case "sources": {
      const kinds: readonly RelationKind[] = step[1]?.kind === undefined
        ? [...TARGETS, "heritage", ...(set.some(({ kind, attrs }) => kind === "package" && attrs?.external === true) ? IMPORTS : [])]
        : [step[1].kind];
      return ordered(set.flatMap(({ id }) => store.incoming(id, kinds)
        .filter((relation) => relationMatchesRole(relation, step[1]?.role))
        .flatMap(({ from }) => store.get(from) ?? [])));
    }
    case "imports": return ordered([
      ...follow(store, modulesOf(store, set.filter(({ kind, subkind }) => kind !== "site" || !IMPORT_SITE_KINDS.has(subkind))), false, step[1]?.typeOnly, step[1]?.external),
      ...importRelationsForSites(store, set.filter(({ kind, subkind }) => kind === "site" && IMPORT_SITE_KINDS.has(subkind)))
        .filter((relation) => importFilter([relation], step[1]?.typeOnly, step[1]?.external).length > 0)
        .flatMap(({ to }) => store.get(to ?? "") ?? []),
    ]);
    case "importedBy": return ordered(follow(store, importSources(store, set, step[1]?.external), true, step[1]?.typeOnly, step[1]?.external));
    case "reachable": return ordered(reachable(store, modulesOf(store, set), step[1]?.typeOnly, step[1]?.external));
    case "heritage":
      return ordered(set.flatMap(({ id }) => store.outgoing(id, ["heritage"]).filter(({ attrs }) => attrs?.heritage === step[1])
        .flatMap(({ to }) => store.get(to ?? "") ?? [])));
    case "container": return ordered(set.flatMap((entity) => store.parent(entity) ?? []));
    case "dependencies":
      return ordered(crateDependencies(store, input, step[1]?.external).flatMap(({ to }) => store.get(to ?? "") ?? []));
    case "where": {
      const entries = Object.entries(step[1]?.attrs ?? {});
      const prefix = step[1]?.modulePathPrefix;
      return set.filter(({ attrs }) => entries.every(([key, value]) => {
        const actual = attrs?.[key];
        if (actual !== undefined && actual !== null && typeof actual === "object") {
          throw new QueryError("invalid-step", `Attribute "${key}" is non-scalar and cannot be filtered with where().`);
        }
        return actual === value;
      }) && (prefix === undefined || (typeof attrs?.modulePath === "string" &&
        (attrs.modulePath === prefix || attrs.modulePath.startsWith(`${prefix}::`)))));
    }
    case "provider": return set.filter(({ provider }) => provider === step[1]);
    case "join": case "orderBy": case "limit": return [];
  }
};

const NARROWING = new Set(["files", "packages", "declarations", "extensions", "members", "sites"]);

/** What the step finds when it does not see the narrowing before it: narrowing steps look everywhere, the others at every entity of the input's kinds. */
const relaxed = (store: Store, step: Step, input: readonly Entity[]): StepCount["relaxed"] => {
  const kinds = new Set(input.map(({ kind }) => kind));
  const providers = new Set(input.map(({ provider }) => provider));
  const inScope = (entities: readonly Entity[]) => entities.filter(({ provider }) => providers.has(provider));
  const found = NARROWING.has(step[0])
    ? inScope(apply(store, step, undefined))
    : apply(store, step, [...kinds].flatMap((kind) => inScope(store.ofKind(kind))));
  const noun = kinds.size === 1 ? `${[...kinds][0]}${input.length === 1 ? "" : "s"}` : "entities";
  return { count: found.length, places: found.slice(0, 3).map(({ location }) => placeOf(location)), selected: `${input.length} ${noun}` };
};

const addFilesScope = (
  store: Store, step: Step, eligible: readonly string[], scope: Set<string>, previous: readonly string[] | undefined,
): readonly string[] => {
  if (step[0] !== "files") return step[0] === "provider" && step[1] === "typescript" ? previous ?? [] : [];
  const declarations: string[] = [];
  const matches = filesStepMatcher(store, step);
  for (const provider of eligible) for (const file of store.universe.get(provider) ?? []) {
    if (!matches(file)) continue;
    scope.add(file);
    if (provider === "typescript" && isDeclarationFile(file) && (previous === undefined || previous.includes(file))) declarations.push(file);
  }
  for (const limit of store.limits) if (limit.targetFile !== undefined &&
    (limit.provider === undefined || eligible.includes(limit.provider)) && matches(limit.targetFile)) scope.add(limit.targetFile);
  return declarations;
};

export const evaluate = (store: Store, steps: readonly Step[]): Evaluation => {
  const trace: StepCount[] = [];
  const limits: Limit[] = [];
  const scope = new Set<string>();
  // Declaration inputs have no module entity to carry their selection into the next step.
  let declarations: readonly string[] = [];
  const touched = new Set<string>();
  const reverseProviders = new Set<string>();
  const selected = new Map<string, Entity>();
  const relations = new Map<string, Relation>();
  let selection: readonly Entity[] | undefined;
  let current: readonly Entity[] | undefined;
  steps.forEach((step, index) => {
    const eligible = eligibleFor(store, step, current, {
      entityProviders: new Set([...selected.values()].map(({ provider }) => provider)),
      paths: scope,
      declarations,
      providers: touched,
    });
    for (const provider of eligible) touched.add(provider);
    if (isReverseStep(step)) for (const provider of eligible) reverseProviders.add(provider);
    const input = current;
    const crossLimits: Limit[] = [];
    if (step[0] === "join") {
      const joined = joinByKey(store, input ?? [], step[1]!);
      current = joined.entities;
      crossLimits.push(...joined.limits);
    } else if (step[0] === "orderBy") {
      const ranked = orderBy(input ?? [], step[1]!);
      current = ranked.entities;
      crossLimits.push(...ranked.limits);
    } else if (step[0] === "limit") {
      current = (input ?? []).slice(0, step[1]!);
      if (index < steps.length - 1) selection = current;
    } else current = apply(store, step, current);
    const inputDeclarations = declarations;
    declarations = addFilesScope(store, step, eligible, scope, input === undefined ? undefined : declarations);
    for (const { location } of current) scope.add(location.file);
    const traversed = walked(store, step, input ?? [], current);
    limits.push(...stepLimits(store, step, index, eligible, input, current, {
      entityIds: new Set([...selected.keys(), ...(input ?? []).map(({ id }) => id), ...current.map(({ id }) => id)]),
      declarations: inputDeclarations, traversed,
      paths: scope,
      scoped: index > 0 || step[0] === "files",
    }), ...crossLimits);
    if (step[0] === "extensions" && ["git-history-by-file", "cpu-profile-by-function"].includes(step[1]?.kind ?? "") &&
      ![...store.collected.values()].some((families) => families.has(step[1]!.kind!))) {
      limits.push({ kind: "not-collected", provider: step[1]!.kind === "git-history-by-file" ? "git-history" : "cpu-profile",
        detail: `No provider collected ${step[1]!.kind} evidence, so an empty answer would not mean none exist.` });
    }
    if (step[0] === "provider" && store.providers.includes(String(step[1]))) {
      const provider = String(step[1]);
      const evidenceProviders = new Set(steps.slice(0, index).flatMap((prior) =>
        prior[0] === "extensions" ? familyProviders(prior) ?? [] : []));
      for (let limitIndex = limits.length - 1; limitIndex >= 0; limitIndex -= 1) {
        const limit = limits[limitIndex]!;
        if (limit.provider !== undefined && limit.provider !== provider && !evidenceProviders.has(limit.provider)) limits.splice(limitIndex, 1);
      }
      for (const candidate of store.providers) if (candidate !== provider && !evidenceProviders.has(candidate)) {
        touched.delete(candidate);
        reverseProviders.delete(candidate);
        const otherProviders = store.providers.filter((name) => name !== candidate);
        for (const file of store.universe.get(candidate) ?? []) {
          if (!otherProviders.some((name) => store.universe.get(name)?.includes(file))) scope.delete(file);
        }
      }
    }
    for (const entity of current) selected.set(entity.id, entity);
    for (const relation of traversed) relations.set(relationKey(relation), relation);
    const first = trace.every(({ count }) => count > 0);
    trace.push({
      count: current.length, label: labelOf(step), step: index + 1,
      places: current.slice(0, MAX_PLACES).map(({ location }) => placeOf(location)),
      ...(current.length === 0 && first && input !== undefined && input.length > 0 ? { relaxed: relaxed(store, step, input) } : {}),
    });
  });
  return {
    items: current ?? [],
    limits: collectLimits(store, limits, scope, touched, reverseProviders),
    steps,
    touched: { entities: [...selected.values()], relations: [...relations.values()] },
    ...(selection === undefined ? {} : { selection }),
    trace,
  };
};
