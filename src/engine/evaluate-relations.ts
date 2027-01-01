/** Purpose: Traverse store relations and order entities for query step evaluation. */
import { globRegex } from "../core/source-globs";

import type { ConsumerRelationKind, Entity, Relation, RelationKind } from "./schema";
import type { SitesArg, Step } from "./steps";
import type { Store } from "./store";

export const TARGETS: readonly RelationKind[] = ["calls", "constructs", "jsx", "references", "type-references"];
export const IMPORTS: readonly RelationKind[] = ["imports", "re-exports"];
export const EXTENSION_RELATIONS: ReadonlySet<string> = new Set(["extension-link", "exposes", "entry-module", "style-origin"]);
export const IMPORT_SITE_KINDS = new Set(["import", "use"]);

export const consumerRelations = (kind: ConsumerRelationKind | undefined): readonly RelationKind[] =>
  kind === undefined ? TARGETS : [kind];

export const relationMatchesRole = (relation: Relation, role: string | undefined): boolean =>
  role === undefined || relation.attrs?.role === role;

export const isReverseStep = (step: Step): boolean =>
  step[0] === "importedBy" || (step[0] === "sources" && (step[1]?.kind === undefined || !EXTENSION_RELATIONS.has(step[1].kind)));

export const ordered = (entities: Iterable<Entity>): Entity[] => {
  const unique = new Map<string, Entity>();
  for (const entity of entities) unique.set(entity.id, entity);
  return [...unique.values()].sort((left, right) =>
    left.location.file.localeCompare(right.location.file) || left.location.line - right.location.line ||
    left.location.column - right.location.column || left.id.localeCompare(right.id));
};

export const ofKind = (store: Store, input: readonly Entity[] | undefined, kind: Entity["kind"]): readonly Entity[] => {
  if (input === undefined) return store.ofKind(kind);
  const isGoModule = ({ kind: entityKind, provider }: Entity): boolean => entityKind === "module" && provider === "go";
  const goModules = input.filter(isGoModule);
  const goFiles = new Set(goModules.map(({ location }) => location.file));
  const descendants = store.descendants(input.filter((entity) => !isGoModule(entity)))
    .filter((entity) => entity.kind === kind);
  const physicalGoFacts = goFiles.size === 0 ? [] : store.ofKind(kind).filter(({ provider, location }) =>
    provider === "go" && goFiles.has(location.file));
  return [...descendants, ...physicalGoFacts];
};

export const modulesOf = (store: Store, input: readonly Entity[]): Entity[] =>
  input.flatMap((entity) => store.moduleOf(entity) ?? []);

export const cratesFor = (store: Store, input: readonly Entity[] | undefined): readonly Entity[] =>
  input === undefined
    ? store.ofKind("package").filter(({ subkind }) => subkind === "crate")
    : input.flatMap((entity) => {
      if (entity.kind === "package") return entity.subkind === "crate" ? [entity] : [];
      const id = entity.attrs?.crateId;
      return typeof id === "string" ? [store.get(id)].filter((crate): crate is Entity => crate !== undefined) : [];
    });

export const crateDependencies = (store: Store, input: readonly Entity[] | undefined, external: boolean | undefined): Relation[] =>
  cratesFor(store, input).flatMap(({ id }) =>
    store.outgoing(id, ["crate-dependency"]).filter(({ external: isExternal }) => (isExternal === true) === (external === true)));

export const importFilter = (relations: readonly Relation[], typeOnly: boolean | undefined, external: boolean | undefined): Relation[] =>
  relations.filter(({ attrs, external: isExternal }) =>
    (typeOnly === undefined || (attrs?.typeOnly === true) === typeOnly) && (isExternal === true) === (external === true));

// Python imports originate at sites, including imports inside functions. Only file traversal projects them to modules.
const moduleEdges = (store: Store, module: Entity, reverse: boolean): readonly Relation[] => {
  if (reverse) return store.incoming(module.id, IMPORTS);
  if (module.provider !== "python") return store.outgoing(module.id, IMPORTS);
  return importRelationsForSites(store, store.descendants([module]).filter(({ kind, subkind }) => kind === "site" && subkind === "import"));
};

const importEnd = (store: Store, edge: Relation, reverse: boolean): Entity | undefined => {
  const entity = store.get(reverse ? edge.from : edge.to ?? "");
  return reverse && entity?.kind === "site" ? store.moduleOf(entity) : entity;
};

export const follow = (
  store: Store,
  modules: readonly Entity[],
  reverse: boolean,
  typeOnly: boolean | undefined,
  external: boolean | undefined,
): Entity[] =>
  modules.flatMap((module) => {
    const edges = importFilter(moduleEdges(store, module, reverse), typeOnly, external);
    return edges.flatMap((edge) => importEnd(store, edge, reverse) ?? []);
  });

export const reachable = (store: Store, start: readonly Entity[], typeOnly: boolean | undefined, external: boolean | undefined): Entity[] => {
  const reached = new Map<string, Entity>();
  for (let frontier = start; frontier.length > 0;) {
    frontier = follow(store, frontier, false, typeOnly, false).filter((module) => !reached.has(module.id));
    for (const module of frontier) reached.set(module.id, module);
  }
  const modules = [...reached.values()];
  return external === true ? [...modules, ...follow(store, [...start, ...modules], false, typeOnly, true)] : modules;
};

export const importSources = (store: Store, input: readonly Entity[], external: boolean | undefined): Entity[] => [
  ...modulesOf(store, input),
  ...(external === true ? input.filter(({ kind, attrs }) => kind === "package" && attrs?.external === true) : []),
];

export const siteMatches = (site: Entity, arg: SitesArg): boolean =>
  (arg.kind === undefined || site.subkind === arg.kind) &&
  (arg.text === undefined || site.text === arg.text) &&
  (arg.textIncludes === undefined || site.text?.includes(arg.textIncludes) === true);

export const importRelationsForSites = (store: Store, sites: readonly Entity[]): Relation[] =>
  sites.flatMap((site) => store.bySite(site.id, IMPORTS));

export const targetsOf = (store: Store, site: Entity, target: { readonly name?: string; readonly file?: string }): Relation[] =>
  [...store.outgoing(site.id, TARGETS), ...importRelationsForSites(store, [site])].filter(({ attrs, to }) =>
    (target.name === undefined || attrs?.targetName === target.name) &&
    (target.file === undefined || globRegex(target.file).test(String(attrs?.targetFile ?? store.get(to ?? "")?.location.file ?? ""))));

/** The relations a step walked from its input to its output; the steps that only filter or climb walk none. */
export const walked = (store: Store, step: Step, input: readonly Entity[], output: readonly Entity[]): Relation[] => {
  const ends = new Set(output.map(({ id }) => id));
  const between = (modules: readonly Entity[], reverse: boolean, typeOnly: boolean | undefined, external: boolean | undefined): Relation[] =>
    modules.flatMap((module) => importFilter(moduleEdges(store, module, reverse), typeOnly, external))
      .filter((edge) => ends.has(importEnd(store, edge, reverse)?.id ?? ""));
  switch (step[0]) {
    case "imports": return [
      ...between(modulesOf(store, input.filter(({ kind, subkind }) => kind !== "site" || !IMPORT_SITE_KINDS.has(subkind))), false, step[1]?.typeOnly, step[1]?.external),
      ...importRelationsForSites(store, input.filter(({ kind, subkind }) => kind === "site" && IMPORT_SITE_KINDS.has(subkind)))
        .filter((relation) => ends.has(relation.to ?? "") && importFilter([relation], step[1]?.typeOnly, step[1]?.external).length > 0),
    ];
    case "importedBy": return between(importSources(store, input, step[1]?.external), true, step[1]?.typeOnly, step[1]?.external);
    case "reachable": {
      const modules = [...modulesOf(store, input), ...output.filter(({ kind }) => kind === "module")];
      return step[1]?.external === true
        ? [...between(modules, false, step[1]?.typeOnly, false), ...between(modules, false, step[1]?.typeOnly, true)]
        : between(modules, false, step[1]?.typeOnly, false);
    }
    case "targets": return input.flatMap((entity) => [
      ...store.outgoing(entity.id, consumerRelations(step[1]?.kind)),
      ...(entity.kind === "site" && IMPORT_SITE_KINDS.has(entity.subkind)
        ? importRelationsForSites(store, [entity]).filter(({ kind }) => step[1]?.kind === undefined || kind === step[1].kind)
        : []),
    ]).filter((relation) => relationMatchesRole(relation, step[1]?.role) && ends.has(relation.to ?? ""));
    case "dependencies":
      return crateDependencies(store, input, step[1]?.external).filter(({ to }) => ends.has(to ?? ""));
    case "sources": {
      const kinds: readonly RelationKind[] = step[1]?.kind === undefined
        ? [...TARGETS, "heritage", ...(input.some(({ kind, attrs }) => kind === "package" && attrs?.external === true) ? IMPORTS : [])]
        : [step[1].kind];
      return input.flatMap(({ id }) => store.incoming(id, kinds))
        .filter((relation) => relationMatchesRole(relation, step[1]?.role) && ends.has(relation.from));
    }
    case "heritage": return input.flatMap(({ id }) => store.outgoing(id, ["heritage"])).filter(({ attrs, to }) => attrs?.heritage === step[1] && ends.has(to ?? ""));
    case "sites": return step[1]?.target === undefined ? [] : output.flatMap((site) => targetsOf(store, site, step[1]?.target ?? {}));
    default: return [];
  }
};
