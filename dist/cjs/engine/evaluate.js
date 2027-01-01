"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.evaluate = void 0;
/** Purpose: Run a step list over the store: the set after each step, its limits, and what an empty step would find unnarrowed. */
const source_globs_1 = require("../core/source-globs");
const capture_limits_1 = require("./capture-limits");
const errors_1 = require("./errors");
const evaluate_relations_1 = require("./evaluate-relations");
const provider_1 = require("./provider");
const limits_1 = require("./limits");
const evaluate_cross_source_1 = require("./evaluate-cross-source");
const schema_1 = require("./schema");
const steps_1 = require("./steps");
const apply = (store, step, input) => {
    const set = input ?? [];
    switch (step[0]) {
        case "files": {
            const filter = (0, capture_limits_1.filesStepFilter)(step);
            const patterns = filter.globs?.map(source_globs_1.globRegex);
            const modules = input === undefined ? store.ofKind("module") : (0, evaluate_relations_1.modulesOf)(store, set);
            return (0, evaluate_relations_1.ordered)(modules.filter(({ attrs, location, subkind }) => (patterns === undefined || patterns.some((pattern) => pattern.test(location.file))) &&
                (filter.kind === undefined || subkind === filter.kind) &&
                (filter.crate === undefined || (Array.isArray(attrs?.crate) ? attrs.crate.includes(filter.crate) : attrs?.crate === filter.crate))));
        }
        case "repositoryFiles": {
            const pattern = step[1] === undefined ? undefined : (0, source_globs_1.globRegex)(step[1]);
            return (0, evaluate_relations_1.ordered)(store.repositoryFiles().filter(({ location }) => pattern === undefined || pattern.test(location.file)));
        }
        case "packages": {
            const arg = step[1] ?? {};
            const pattern = arg.glob === undefined ? undefined : (0, source_globs_1.globRegex)(arg.glob);
            return (0, evaluate_relations_1.ordered)((0, evaluate_relations_1.ofKind)(store, input, "package").filter(({ name, location, subkind }) => (arg.kind === undefined || subkind === arg.kind) && (arg.name === undefined || name === arg.name) &&
                (pattern === undefined || pattern.test(location.file))));
        }
        case "declarations": {
            const arg = step[1] ?? {};
            return (0, evaluate_relations_1.ordered)((0, evaluate_relations_1.ofKind)(store, input, "declaration").filter((entity) => (arg.kind === undefined || entity.subkind === arg.kind) && (arg.name === undefined || entity.name === arg.name) &&
                (arg.qualifiedName === undefined || (entity.qualifiedName ?? entity.name) === arg.qualifiedName) &&
                (arg.exported === undefined || entity.exported === arg.exported)));
        }
        case "extensions":
            return (0, evaluate_relations_1.ordered)((0, evaluate_relations_1.ofKind)(store, input, "extension").filter(({ name, subkind }) => (step[1]?.name === undefined || name === step[1].name) && (step[1]?.kind === undefined || subkind === step[1].kind)));
        case "members":
            return (0, evaluate_relations_1.ordered)((0, evaluate_relations_1.ofKind)(store, input, "member").filter(({ name }) => step[1]?.name === undefined || name === step[1].name));
        case "sites": {
            const arg = step[1] ?? {};
            return (0, evaluate_relations_1.ordered)((0, evaluate_relations_1.ofKind)(store, input, "site").filter((site) => (0, evaluate_relations_1.siteMatches)(site, arg) &&
                (arg.target === undefined || (0, evaluate_relations_1.targetsOf)(store, site, arg.target).length > 0)));
        }
        case "targets": return (0, evaluate_relations_1.ordered)(set.flatMap((entity) => [
            ...store.outgoing(entity.id, (0, evaluate_relations_1.consumerRelations)(step[1]?.kind)),
            ...(entity.kind === "site" && evaluate_relations_1.IMPORT_SITE_KINDS.has(entity.subkind)
                ? (0, evaluate_relations_1.importRelationsForSites)(store, [entity]).filter(({ kind }) => step[1]?.kind === undefined || kind === step[1].kind)
                : []),
        ].filter((relation) => (0, evaluate_relations_1.relationMatchesRole)(relation, step[1]?.role)).flatMap(({ to }) => store.get(to ?? "") ?? [])));
        case "sources": {
            const kinds = step[1]?.kind === undefined
                ? [...evaluate_relations_1.TARGETS, "heritage", ...(set.some(({ kind, attrs }) => kind === "package" && attrs?.external === true) ? evaluate_relations_1.IMPORTS : [])]
                : [step[1].kind];
            return (0, evaluate_relations_1.ordered)(set.flatMap(({ id }) => store.incoming(id, kinds)
                .filter((relation) => (0, evaluate_relations_1.relationMatchesRole)(relation, step[1]?.role))
                .flatMap(({ from }) => store.get(from) ?? [])));
        }
        case "imports": return (0, evaluate_relations_1.ordered)([
            ...(0, evaluate_relations_1.follow)(store, (0, evaluate_relations_1.modulesOf)(store, set.filter(({ kind, subkind }) => kind !== "site" || !evaluate_relations_1.IMPORT_SITE_KINDS.has(subkind))), false, step[1]?.typeOnly, step[1]?.external),
            ...(0, evaluate_relations_1.importRelationsForSites)(store, set.filter(({ kind, subkind }) => kind === "site" && evaluate_relations_1.IMPORT_SITE_KINDS.has(subkind)))
                .filter((relation) => (0, evaluate_relations_1.importFilter)([relation], step[1]?.typeOnly, step[1]?.external).length > 0)
                .flatMap(({ to }) => store.get(to ?? "") ?? []),
        ]);
        case "importedBy": return (0, evaluate_relations_1.ordered)((0, evaluate_relations_1.follow)(store, (0, evaluate_relations_1.importSources)(store, set, step[1]?.external), true, step[1]?.typeOnly, step[1]?.external));
        case "reachable": return (0, evaluate_relations_1.ordered)((0, evaluate_relations_1.reachable)(store, (0, evaluate_relations_1.modulesOf)(store, set), step[1]?.typeOnly, step[1]?.external));
        case "heritage":
            return (0, evaluate_relations_1.ordered)(set.flatMap(({ id }) => store.outgoing(id, ["heritage"]).filter(({ attrs }) => attrs?.heritage === step[1])
                .flatMap(({ to }) => store.get(to ?? "") ?? [])));
        case "container": return (0, evaluate_relations_1.ordered)(set.flatMap((entity) => store.parent(entity) ?? []));
        case "dependencies":
            return (0, evaluate_relations_1.ordered)((0, evaluate_relations_1.crateDependencies)(store, input, step[1]?.external).flatMap(({ to }) => store.get(to ?? "") ?? []));
        case "where": {
            const entries = Object.entries(step[1]?.attrs ?? {});
            const prefix = step[1]?.modulePathPrefix;
            return set.filter(({ attrs }) => entries.every(([key, value]) => {
                const actual = attrs?.[key];
                if (actual !== undefined && actual !== null && typeof actual === "object") {
                    throw new errors_1.QueryError("invalid-step", `Attribute "${key}" is non-scalar and cannot be filtered with where().`);
                }
                return actual === value;
            }) && (prefix === undefined || (typeof attrs?.modulePath === "string" &&
                (attrs.modulePath === prefix || attrs.modulePath.startsWith(`${prefix}::`)))));
        }
        case "provider": return set.filter(({ provider }) => provider === step[1]);
        case "join":
        case "orderBy":
        case "limit": return [];
    }
};
const NARROWING = new Set(["files", "packages", "declarations", "extensions", "members", "sites"]);
/** What the step finds when it does not see the narrowing before it: narrowing steps look everywhere, the others at every entity of the input's kinds. */
const relaxed = (store, step, input) => {
    const kinds = new Set(input.map(({ kind }) => kind));
    const providers = new Set(input.map(({ provider }) => provider));
    const inScope = (entities) => entities.filter(({ provider }) => providers.has(provider));
    const found = NARROWING.has(step[0])
        ? inScope(apply(store, step, undefined))
        : apply(store, step, [...kinds].flatMap((kind) => inScope(store.ofKind(kind))));
    const noun = kinds.size === 1 ? `${[...kinds][0]}${input.length === 1 ? "" : "s"}` : "entities";
    return { count: found.length, places: found.slice(0, 3).map(({ location }) => (0, schema_1.placeOf)(location)), selected: `${input.length} ${noun}` };
};
const addFilesScope = (store, step, eligible, scope, previous) => {
    if (step[0] !== "files")
        return step[0] === "provider" && step[1] === "typescript" ? previous ?? [] : [];
    const declarations = [];
    const matches = (0, capture_limits_1.filesStepMatcher)(store, step);
    for (const provider of eligible)
        for (const file of store.universe.get(provider) ?? []) {
            if (!matches(file))
                continue;
            scope.add(file);
            if (provider === "typescript" && (0, provider_1.isDeclarationFile)(file) && (previous === undefined || previous.includes(file)))
                declarations.push(file);
        }
    for (const limit of store.limits)
        if (limit.targetFile !== undefined &&
            (limit.provider === undefined || eligible.includes(limit.provider)) && matches(limit.targetFile))
            scope.add(limit.targetFile);
    return declarations;
};
const evaluate = (store, steps) => {
    const trace = [];
    const limits = [];
    const scope = new Set();
    // Declaration inputs have no module entity to carry their selection into the next step.
    let declarations = [];
    const touched = new Set();
    const reverseProviders = new Set();
    const selected = new Map();
    const relations = new Map();
    let selection;
    let current;
    steps.forEach((step, index) => {
        const eligible = (0, limits_1.eligibleFor)(store, step, current, {
            entityProviders: new Set([...selected.values()].map(({ provider }) => provider)),
            paths: scope,
            declarations,
            providers: touched,
        });
        for (const provider of eligible)
            touched.add(provider);
        if ((0, evaluate_relations_1.isReverseStep)(step))
            for (const provider of eligible)
                reverseProviders.add(provider);
        const input = current;
        const crossLimits = [];
        if (step[0] === "join") {
            const joined = (0, evaluate_cross_source_1.joinByKey)(store, input ?? [], step[1]);
            current = joined.entities;
            crossLimits.push(...joined.limits);
        }
        else if (step[0] === "orderBy") {
            const ranked = (0, evaluate_cross_source_1.orderBy)(input ?? [], step[1]);
            current = ranked.entities;
            crossLimits.push(...ranked.limits);
        }
        else if (step[0] === "limit") {
            current = (input ?? []).slice(0, step[1]);
            if (index < steps.length - 1)
                selection = current;
        }
        else
            current = apply(store, step, current);
        const inputDeclarations = declarations;
        declarations = addFilesScope(store, step, eligible, scope, input === undefined ? undefined : declarations);
        for (const { location } of current)
            scope.add(location.file);
        const traversed = (0, evaluate_relations_1.walked)(store, step, input ?? [], current);
        limits.push(...(0, limits_1.stepLimits)(store, step, index, eligible, input, current, {
            entityIds: new Set([...selected.keys(), ...(input ?? []).map(({ id }) => id), ...current.map(({ id }) => id)]),
            declarations: inputDeclarations, traversed,
            paths: scope,
            scoped: index > 0 || step[0] === "files",
        }), ...crossLimits);
        if (step[0] === "extensions" && ["git-history-by-file", "cpu-profile-by-function"].includes(step[1]?.kind ?? "") &&
            ![...store.collected.values()].some((families) => families.has(step[1].kind))) {
            limits.push({ kind: "not-collected", provider: step[1].kind === "git-history-by-file" ? "git-history" : "cpu-profile",
                detail: `No provider collected ${step[1].kind} evidence, so an empty answer would not mean none exist.` });
        }
        if (step[0] === "provider" && store.providers.includes(String(step[1]))) {
            const provider = String(step[1]);
            const evidenceProviders = new Set(steps.slice(0, index).flatMap((prior) => prior[0] === "extensions" ? (0, limits_1.familyProviders)(prior) ?? [] : []));
            for (let limitIndex = limits.length - 1; limitIndex >= 0; limitIndex -= 1) {
                const limit = limits[limitIndex];
                if (limit.provider !== undefined && limit.provider !== provider && !evidenceProviders.has(limit.provider))
                    limits.splice(limitIndex, 1);
            }
            for (const candidate of store.providers)
                if (candidate !== provider && !evidenceProviders.has(candidate)) {
                    touched.delete(candidate);
                    reverseProviders.delete(candidate);
                    const otherProviders = store.providers.filter((name) => name !== candidate);
                    for (const file of store.universe.get(candidate) ?? []) {
                        if (!otherProviders.some((name) => store.universe.get(name)?.includes(file)))
                            scope.delete(file);
                    }
                }
        }
        for (const entity of current)
            selected.set(entity.id, entity);
        for (const relation of traversed)
            relations.set((0, schema_1.relationKey)(relation), relation);
        const first = trace.every(({ count }) => count > 0);
        trace.push({
            count: current.length, label: (0, steps_1.labelOf)(step), step: index + 1,
            places: current.slice(0, schema_1.MAX_PLACES).map(({ location }) => (0, schema_1.placeOf)(location)),
            ...(current.length === 0 && first && input !== undefined && input.length > 0 ? { relaxed: relaxed(store, step, input) } : {}),
        });
    });
    return {
        items: current ?? [],
        limits: (0, limits_1.collectLimits)(store, limits, scope, touched, reverseProviders),
        steps,
        touched: { entities: [...selected.values()], relations: [...relations.values()] },
        ...(selection === undefined ? {} : { selection }),
        trace,
    };
};
exports.evaluate = evaluate;
