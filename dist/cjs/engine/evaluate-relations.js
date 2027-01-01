"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.walked = exports.targetsOf = exports.importRelationsForSites = exports.siteMatches = exports.importSources = exports.reachable = exports.follow = exports.importFilter = exports.crateDependencies = exports.cratesFor = exports.modulesOf = exports.ofKind = exports.ordered = exports.isReverseStep = exports.relationMatchesRole = exports.consumerRelations = exports.IMPORT_SITE_KINDS = exports.EXTENSION_RELATIONS = exports.IMPORTS = exports.TARGETS = void 0;
/** Purpose: Traverse store relations and order entities for query step evaluation. */
const source_globs_1 = require("../core/source-globs");
exports.TARGETS = ["calls", "constructs", "jsx", "references", "type-references"];
exports.IMPORTS = ["imports", "re-exports"];
exports.EXTENSION_RELATIONS = new Set(["extension-link", "exposes", "entry-module", "style-origin"]);
exports.IMPORT_SITE_KINDS = new Set(["import", "use"]);
const consumerRelations = (kind) => kind === undefined ? exports.TARGETS : [kind];
exports.consumerRelations = consumerRelations;
const relationMatchesRole = (relation, role) => role === undefined || relation.attrs?.role === role;
exports.relationMatchesRole = relationMatchesRole;
const isReverseStep = (step) => step[0] === "importedBy" || (step[0] === "sources" && (step[1]?.kind === undefined || !exports.EXTENSION_RELATIONS.has(step[1].kind)));
exports.isReverseStep = isReverseStep;
const ordered = (entities) => {
    const unique = new Map();
    for (const entity of entities)
        unique.set(entity.id, entity);
    return [...unique.values()].sort((left, right) => left.location.file.localeCompare(right.location.file) || left.location.line - right.location.line ||
        left.location.column - right.location.column || left.id.localeCompare(right.id));
};
exports.ordered = ordered;
const ofKind = (store, input, kind) => {
    if (input === undefined)
        return store.ofKind(kind);
    const isGoModule = ({ kind: entityKind, provider }) => entityKind === "module" && provider === "go";
    const goModules = input.filter(isGoModule);
    const goFiles = new Set(goModules.map(({ location }) => location.file));
    const descendants = store.descendants(input.filter((entity) => !isGoModule(entity)))
        .filter((entity) => entity.kind === kind);
    const physicalGoFacts = goFiles.size === 0 ? [] : store.ofKind(kind).filter(({ provider, location }) => provider === "go" && goFiles.has(location.file));
    return [...descendants, ...physicalGoFacts];
};
exports.ofKind = ofKind;
const modulesOf = (store, input) => input.flatMap((entity) => store.moduleOf(entity) ?? []);
exports.modulesOf = modulesOf;
const cratesFor = (store, input) => input === undefined
    ? store.ofKind("package").filter(({ subkind }) => subkind === "crate")
    : input.flatMap((entity) => {
        if (entity.kind === "package")
            return entity.subkind === "crate" ? [entity] : [];
        const id = entity.attrs?.crateId;
        return typeof id === "string" ? [store.get(id)].filter((crate) => crate !== undefined) : [];
    });
exports.cratesFor = cratesFor;
const crateDependencies = (store, input, external) => (0, exports.cratesFor)(store, input).flatMap(({ id }) => store.outgoing(id, ["crate-dependency"]).filter(({ external: isExternal }) => (isExternal === true) === (external === true)));
exports.crateDependencies = crateDependencies;
const importFilter = (relations, typeOnly, external) => relations.filter(({ attrs, external: isExternal }) => (typeOnly === undefined || (attrs?.typeOnly === true) === typeOnly) && (isExternal === true) === (external === true));
exports.importFilter = importFilter;
// Python imports originate at sites, including imports inside functions. Only file traversal projects them to modules.
const moduleEdges = (store, module, reverse) => {
    if (reverse)
        return store.incoming(module.id, exports.IMPORTS);
    if (module.provider !== "python")
        return store.outgoing(module.id, exports.IMPORTS);
    return (0, exports.importRelationsForSites)(store, store.descendants([module]).filter(({ kind, subkind }) => kind === "site" && subkind === "import"));
};
const importEnd = (store, edge, reverse) => {
    const entity = store.get(reverse ? edge.from : edge.to ?? "");
    return reverse && entity?.kind === "site" ? store.moduleOf(entity) : entity;
};
const follow = (store, modules, reverse, typeOnly, external) => modules.flatMap((module) => {
    const edges = (0, exports.importFilter)(moduleEdges(store, module, reverse), typeOnly, external);
    return edges.flatMap((edge) => importEnd(store, edge, reverse) ?? []);
});
exports.follow = follow;
const reachable = (store, start, typeOnly, external) => {
    const reached = new Map();
    for (let frontier = start; frontier.length > 0;) {
        frontier = (0, exports.follow)(store, frontier, false, typeOnly, false).filter((module) => !reached.has(module.id));
        for (const module of frontier)
            reached.set(module.id, module);
    }
    const modules = [...reached.values()];
    return external === true ? [...modules, ...(0, exports.follow)(store, [...start, ...modules], false, typeOnly, true)] : modules;
};
exports.reachable = reachable;
const importSources = (store, input, external) => [
    ...(0, exports.modulesOf)(store, input),
    ...(external === true ? input.filter(({ kind, attrs }) => kind === "package" && attrs?.external === true) : []),
];
exports.importSources = importSources;
const siteMatches = (site, arg) => (arg.kind === undefined || site.subkind === arg.kind) &&
    (arg.text === undefined || site.text === arg.text) &&
    (arg.textIncludes === undefined || site.text?.includes(arg.textIncludes) === true);
exports.siteMatches = siteMatches;
const importRelationsForSites = (store, sites) => sites.flatMap((site) => store.bySite(site.id, exports.IMPORTS));
exports.importRelationsForSites = importRelationsForSites;
const targetsOf = (store, site, target) => [...store.outgoing(site.id, exports.TARGETS), ...(0, exports.importRelationsForSites)(store, [site])].filter(({ attrs, to }) => (target.name === undefined || attrs?.targetName === target.name) &&
    (target.file === undefined || (0, source_globs_1.globRegex)(target.file).test(String(attrs?.targetFile ?? store.get(to ?? "")?.location.file ?? ""))));
exports.targetsOf = targetsOf;
/** The relations a step walked from its input to its output; the steps that only filter or climb walk none. */
const walked = (store, step, input, output) => {
    const ends = new Set(output.map(({ id }) => id));
    const between = (modules, reverse, typeOnly, external) => modules.flatMap((module) => (0, exports.importFilter)(moduleEdges(store, module, reverse), typeOnly, external))
        .filter((edge) => ends.has(importEnd(store, edge, reverse)?.id ?? ""));
    switch (step[0]) {
        case "imports": return [
            ...between((0, exports.modulesOf)(store, input.filter(({ kind, subkind }) => kind !== "site" || !exports.IMPORT_SITE_KINDS.has(subkind))), false, step[1]?.typeOnly, step[1]?.external),
            ...(0, exports.importRelationsForSites)(store, input.filter(({ kind, subkind }) => kind === "site" && exports.IMPORT_SITE_KINDS.has(subkind)))
                .filter((relation) => ends.has(relation.to ?? "") && (0, exports.importFilter)([relation], step[1]?.typeOnly, step[1]?.external).length > 0),
        ];
        case "importedBy": return between((0, exports.importSources)(store, input, step[1]?.external), true, step[1]?.typeOnly, step[1]?.external);
        case "reachable": {
            const modules = [...(0, exports.modulesOf)(store, input), ...output.filter(({ kind }) => kind === "module")];
            return step[1]?.external === true
                ? [...between(modules, false, step[1]?.typeOnly, false), ...between(modules, false, step[1]?.typeOnly, true)]
                : between(modules, false, step[1]?.typeOnly, false);
        }
        case "targets": return input.flatMap((entity) => [
            ...store.outgoing(entity.id, (0, exports.consumerRelations)(step[1]?.kind)),
            ...(entity.kind === "site" && exports.IMPORT_SITE_KINDS.has(entity.subkind)
                ? (0, exports.importRelationsForSites)(store, [entity]).filter(({ kind }) => step[1]?.kind === undefined || kind === step[1].kind)
                : []),
        ]).filter((relation) => (0, exports.relationMatchesRole)(relation, step[1]?.role) && ends.has(relation.to ?? ""));
        case "dependencies":
            return (0, exports.crateDependencies)(store, input, step[1]?.external).filter(({ to }) => ends.has(to ?? ""));
        case "sources": {
            const kinds = step[1]?.kind === undefined
                ? [...exports.TARGETS, "heritage", ...(input.some(({ kind, attrs }) => kind === "package" && attrs?.external === true) ? exports.IMPORTS : [])]
                : [step[1].kind];
            return input.flatMap(({ id }) => store.incoming(id, kinds))
                .filter((relation) => (0, exports.relationMatchesRole)(relation, step[1]?.role) && ends.has(relation.from));
        }
        case "heritage": return input.flatMap(({ id }) => store.outgoing(id, ["heritage"])).filter(({ attrs, to }) => attrs?.heritage === step[1] && ends.has(to ?? ""));
        case "sites": return step[1]?.target === undefined ? [] : output.flatMap((site) => (0, exports.targetsOf)(store, site, step[1]?.target ?? {}));
        default: return [];
    }
};
exports.walked = walked;
