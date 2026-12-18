"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Store = void 0;
const languages_1 = require("../languages");
const escapeExtension = (extension) => extension.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const codePath = new RegExp(`\\.(?:${(0, languages_1.allSourceExtensions)().map(escapeExtension).join("|")})$`, "iu");
class Store {
    provenance;
    repository;
    entityById = new Map();
    entitiesByKind = new Map();
    outgoingBy = new Map();
    incomingBy = new Map();
    bySiteMap = new Map();
    moduleByFile = new Map();
    repositoryCache;
    providers;
    collected = new Map();
    universe = new Map();
    sourceGlobs = new Map();
    excludedDirectories = new Map();
    /** Limits that hold for the whole run or name a file; the evaluator selects the ones in a query's scope. */
    limits = [];
    limitFamilies = new Map();
    limitScopes = new Map();
    constructor(outputs, provenance, 
    /** Existing non-module files, read on first use; undefined when the run has no file listing. */
    repository) {
        this.provenance = provenance;
        this.repository = repository;
        this.providers = outputs.map(({ provider }) => provider);
        for (const output of outputs) {
            this.collected.set(output.provider, output.collected);
            this.universe.set(output.provider, output.universe);
            if (output.sourceGlobs !== undefined)
                this.sourceGlobs.set(output.provider, output.sourceGlobs);
            if (output.excludedDirectories !== undefined)
                this.excludedDirectories.set(output.provider, output.excludedDirectories);
            this.limits.push(...output.limits);
            for (const [limit, families] of output.limitFamilies ?? [])
                this.limitFamilies.set(limit, families);
            for (const [limit, scope] of output.limitScopes ?? [])
                this.limitScopes.set(limit, scope);
            for (const entity of output.entities) {
                if (this.entityById.has(entity.id))
                    continue;
                this.entityById.set(entity.id, entity);
                const byKind = this.entitiesByKind.get(entity.kind);
                if (byKind === undefined)
                    this.entitiesByKind.set(entity.kind, [entity]);
                else
                    byKind.push(entity);
                if (entity.kind === "module")
                    this.moduleByFile.set(entity.location.file, entity);
            }
            for (const relation of output.relations) {
                const outgoing = this.outgoingBy.get(relation.from);
                if (outgoing === undefined)
                    this.outgoingBy.set(relation.from, [relation]);
                else
                    outgoing.push(relation);
                if (relation.to !== undefined) {
                    const incoming = this.incomingBy.get(relation.to);
                    if (incoming === undefined)
                        this.incomingBy.set(relation.to, [relation]);
                    else
                        incoming.push(relation);
                }
                if (relation.site !== undefined) {
                    const bySite = this.bySiteMap.get(relation.site);
                    if (bySite === undefined)
                        this.bySiteMap.set(relation.site, [relation]);
                    else
                        bySite.push(relation);
                }
            }
        }
        for (const { path, reason, kind } of provenance.limits) {
            if (kind === "directory" || kind === "symlink" || codePath.test(path))
                this.limits.push({
                    detail: `${path} was not captured (${reason}); its facts are missing`,
                    kind: "uncaptured", location: { file: path }, pathKind: kind,
                });
        }
    }
    get hasRepositoryFiles() {
        return this.repository !== undefined;
    }
    familiesOf(limit) {
        return this.scopeOf(limit)?.families;
    }
    scopeOf(limit) {
        const scope = this.limitScopes.get(limit);
        const families = scope?.families ?? this.limitFamilies.get(limit);
        if (families === undefined)
            return undefined;
        return { ...(scope ?? {}), families };
    }
    repositoryFiles() {
        this.repositoryCache ??= this.repository?.() ?? [];
        return this.repositoryCache;
    }
    ofKind(kind) {
        return this.entitiesByKind.get(kind) ?? [];
    }
    /** Every relation of the given kinds, in the order the providers listed them. */
    relations(kinds) {
        return [...this.outgoingBy.values()].flat().filter(({ kind }) => kinds.includes(kind));
    }
    get(id) {
        return this.entityById.get(id);
    }
    outgoing(id, kinds) {
        return (this.outgoingBy.get(id) ?? []).filter(({ kind }) => kinds.includes(kind));
    }
    incoming(id, kinds) {
        return (this.incomingBy.get(id) ?? []).filter(({ kind }) => kinds.includes(kind));
    }
    bySite(siteId, kinds) {
        return (this.bySiteMap.get(siteId) ?? []).filter(({ kind }) => kinds.includes(kind));
    }
    /** The module that holds an entity, by file; the entity itself when it is a module. */
    moduleOf(entity) {
        return this.moduleByFile.get(entity.location.file);
    }
    /** Everything the entities contain, at any depth, not the entities themselves. */
    descendants(entities) {
        const found = new Map();
        const visit = (id) => {
            for (const { to } of this.outgoing(id, ["contains"])) {
                const child = to === undefined ? undefined : this.entityById.get(to);
                if (child === undefined || found.has(child.id))
                    continue;
                found.set(child.id, child);
                visit(child.id);
            }
        };
        for (const { id } of entities)
            visit(id);
        return [...found.values()];
    }
    parent(entity) {
        const [parent] = this.incoming(entity.id, ["contains"]);
        return parent === undefined ? undefined : this.entityById.get(parent.from);
    }
}
exports.Store = Store;
