"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalisePackageSurface = void 0;
const schema_1 = require("../../engine/schema");
const provider = "typescript";
const moduleId = (file) => (0, schema_1.idOf)(provider, "module", file, "<module>", 1, 1);
const declarationId = (fact, location) => (0, schema_1.idOf)(provider, fact.kind === "member" ? "member" : "declaration", fact.filePath, fact.qualifiedName, location.line, location.column);
const locationOf = (file, span) => ({
    column: span.column, endColumn: span.endColumn, endLine: span.endLine, file, line: span.line,
});
const packagePaths = (manifest, universe) => {
    const directory = manifest.includes("/") ? manifest.slice(0, manifest.lastIndexOf("/")) : "";
    return [manifest, ...universe.filter((file) => directory === "" || file.startsWith(`${directory}/`))];
};
const entryId = (manifest, entry) => `${(0, schema_1.siteIdOf)(provider, "package-entry", manifest, entry.line, entry.column, entry.endLine, entry.endColumn)}:${encodeURIComponent([entry.field, entry.subpath, entry.conditionPath.join("/"), entry.arrayOrdinals.join("/")].join("|"))}`;
const entryLimit = (fact, entry, detail) => ({
    detail: detail ?? `Package entry ${entry.target ?? "<blocked>"} is ${entry.state}; its exposed declarations are not complete`,
    kind: "not-collected",
    location: { column: entry.column, file: fact.manifest, line: entry.line },
    provider,
});
const matchingEntity = (entities, fact, location) => entities.find((entity) => entity.provider === provider && entity.location.file === fact.filePath &&
    entity.location.line === location.line && entity.location.column === location.column &&
    entity.kind === (fact.kind === "member" ? "member" : "declaration"));
const supportEntity = (fact, location) => ({
    attrs: { external: fact.external },
    certainty: "compiler",
    exported: true,
    id: declarationId(fact, location),
    kind: fact.kind === "member" ? "member" : "declaration",
    location: locationOf(fact.filePath, location),
    name: fact.name,
    provider,
    qualifiedName: fact.qualifiedName,
    subkind: fact.kind,
});
const normalise = (fact, base) => {
    const families = ["package:npm-package", "site:package-entry", "declaration", "member", "relation:entry-module", "relation:exposes"];
    if (fact === undefined)
        return { entities: [], families, relations: [] };
    if (fact.state !== "valid") {
        const limit = { detail: `Package manifest ${fact.manifest} is ${fact.state}`, kind: "not-collected", location: { file: fact.manifest }, provider };
        const scopes = new Map([[limit, {
                    families: ["package:npm-package", "site:package-entry", "relation:entry-module", "relation:exposes"],
                    paths: packagePaths(fact.manifest, base.universe),
                }]]);
        return { entities: [], families, limitScopes: scopes, limits: [limit], relations: [] };
    }
    const packageEntity = (0, schema_1.idOf)(provider, "package", fact.manifest, fact.packageName ?? "<package>", 1, 1);
    const entities = [{
            certainty: "syntax", id: packageEntity, kind: "package", location: { column: 1, file: fact.manifest, line: 1 },
            name: fact.packageName, provider, subkind: "npm-package",
        }];
    const relations = [];
    const limits = [];
    const limitScopes = new Map();
    const seen = new Set([packageEntity]);
    const modules = new Map(base.entities.filter(({ kind }) => kind === "module").map((entity) => [entity.location.file, entity]));
    for (const entry of fact.entries) {
        const id = entryId(fact.manifest, entry);
        entities.push({
            attrs: {
                arrayOrdinals: entry.arrayOrdinals.join("/"), condition: entry.conditionPath.join("/"),
                field: entry.field, state: entry.state, subpath: entry.subpath,
            },
            certainty: "syntax", id, kind: "site", location: locationOf(fact.manifest, entry),
            name: entry.target ?? "<blocked>", provider, subkind: "package-entry", text: entry.target,
        });
        relations.push({ certainty: "syntax", from: packageEntity, kind: "contains", location: locationOf(fact.manifest, entry), provider, resolved: true, to: id });
        if (entry.state === "resolved" && entry.module !== undefined) {
            let module = modules.get(entry.module);
            if (module === undefined) {
                module = { certainty: "compiler", id: moduleId(entry.module), kind: "module", location: { column: 1, file: entry.module, line: 1 },
                    name: entry.module.split("/").at(-1), provider, qualifiedName: entry.module, subkind: "support" };
                modules.set(entry.module, module);
                if (!seen.has(module.id)) {
                    entities.push(module);
                    seen.add(module.id);
                }
            }
            relations.push({ certainty: "compiler", from: id, kind: "entry-module", location: locationOf(fact.manifest, entry), provider, resolved: true, to: module.id });
            const relatedFiles = new Set([entry.module, ...(entry.relatedFiles ?? [])]);
            for (const sourceLimit of base.limits.filter((limit) => limit.provider === provider && relatedFiles.has(limit.location?.file ?? ""))) {
                const limit = {
                    ...sourceLimit,
                    detail: `Package entry ${entry.target ?? entry.module} is incomplete: ${sourceLimit.detail}`,
                    kind: "not-collected", provider,
                };
                limits.push(limit);
                limitScopes.set(limit, {
                    families: ["site:package-entry", "relation:entry-module", "relation:exposes"],
                    subjects: [id],
                });
            }
        }
        for (const detail of entry.incomplete ?? []) {
            const limit = entryLimit(fact, entry, `Package entry ${entry.target ?? entry.module} is incomplete: ${detail}`);
            limits.push(limit);
            limitScopes.set(limit, {
                families: ["site:package-entry", "relation:entry-module", "relation:exposes"],
                subjects: [id],
            });
        }
        if (entry.state !== "resolved" && entry.state !== "blocked") {
            const limit = entryLimit(fact, entry);
            limits.push(limit);
            limitScopes.set(limit, {
                families: ["site:package-entry", "relation:entry-module", "relation:exposes"],
                subjects: [id],
            });
        }
    }
    const declarations = fact.declarations.map((declaration) => {
        const locations = declaration.locations.length > 0 ? declaration.locations : [declaration];
        const targets = locations.map((location) => {
            const actual = matchingEntity(base.entities, declaration, location);
            if (actual !== undefined)
                return { entity: actual, location, synthetic: false };
            const entity = supportEntity(declaration, location);
            if (!seen.has(entity.id)) {
                entities.push(entity);
                seen.add(entity.id);
            }
            if (!declaration.external) {
                let mod = modules.get(declaration.filePath);
                if (mod === undefined) {
                    mod = { certainty: "compiler", id: moduleId(declaration.filePath), kind: "module",
                        location: { column: 1, file: declaration.filePath, line: 1 }, name: declaration.filePath.split("/").at(-1),
                        provider, qualifiedName: declaration.filePath, subkind: "support" };
                    modules.set(declaration.filePath, mod);
                    if (!seen.has(mod.id)) {
                        entities.push(mod);
                        seen.add(mod.id);
                    }
                }
            }
            return { entity, location, synthetic: true };
        });
        return { declaration, targets };
    });
    for (const { declaration, targets } of declarations) {
        for (const { entity, location, synthetic } of targets) {
            if (!synthetic)
                continue;
            const parentName = declaration.parentName;
            const parent = parentName === undefined ? (declaration.external ? undefined : modules.get(declaration.filePath)) :
                entities.find(({ location: parentLocation, qualifiedName, name, subkind }) => parentLocation.file === declaration.filePath && (qualifiedName ?? name) === parentName && subkind === declaration.parentKind) ??
                    base.entities.find(({ location: parentLocation, qualifiedName, name, subkind }) => parentLocation.file === declaration.filePath && (qualifiedName ?? name) === parentName && subkind === declaration.parentKind);
            if (parent !== undefined)
                relations.push({ certainty: "syntax", from: parent.id, kind: "contains", location: locationOf(declaration.filePath, location), provider, resolved: true, to: entity.id });
        }
    }
    for (const { declaration, targets } of declarations) {
        for (const entry of fact.entries.filter(({ state, module, subpath }) => state === "resolved" && declaration.aliases.some((alias) => alias.module === module && alias.subpath === subpath))) {
            const source = entryId(fact.manifest, entry);
            const aliases = declaration.aliases.filter(({ module, subpath }) => module === entry.module && subpath === entry.subpath);
            for (const { entity: target } of targets)
                for (const alias of aliases.length > 0 ? aliases : [{ ...declaration, name: declaration.name, subpath: entry.subpath }]) {
                    relations.push({
                        attrs: { alias: alias.name, documented: declaration.documented, exportedAs: alias.name, static: declaration.static },
                        certainty: "compiler", ...(declaration.external ? { external: true } : {}), from: source, kind: "exposes", location: locationOf(alias.filePath, alias),
                        provider, resolved: true, to: target.id,
                    });
                }
        }
    }
    return { entities, families, limitScopes, limits, relations };
};
exports.normalisePackageSurface = normalise;
