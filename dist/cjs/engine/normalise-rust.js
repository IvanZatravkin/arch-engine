"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.addRustCargo = exports.addRustSyntax = void 0;
const schema_1 = require("./schema");
const encloses = ({ location: outer }, { location: inner }) => outer.endLine !== undefined && outer.endColumn !== undefined &&
    (outer.line < inner.line || (outer.line === inner.line && outer.column <= inner.column)) &&
    (outer.endLine > inner.line || (outer.endLine === inner.line && outer.endColumn > inner.column));
/** A literal sits in the narrowest declaration whose span holds it, else in its module. */
const addRustSyntax = (tree, syntax) => {
    const provider = "rust";
    const entities = [];
    const relations = [];
    const declarations = new Map();
    for (const entity of tree.entities.filter(({ kind }) => kind === "declaration")) {
        declarations.set(entity.location.file, [...(declarations.get(entity.location.file) ?? []), entity]);
    }
    const modules = new Map(tree.entities.filter(({ kind }) => kind === "module").map((module) => [module.location.file, module]));
    for (const fact of syntax) {
        const literal = fact.kind === "string-literal";
        const { endColumn, endLine } = fact;
        const subkind = literal ? "literal" : "test-module";
        const site = {
            attrs: literal ? { inMacro: fact.inMacro, inTestCode: fact.inTestCode } : { inline: fact.inline },
            certainty: "syntax", id: (0, schema_1.siteIdOf)(provider, subkind, fact.filePath, fact.line, fact.column, endLine, endColumn), kind: "site",
            location: { column: fact.column, file: fact.filePath, line: fact.line, ...(endLine === undefined ? {} : { endColumn, endLine }) },
            provider, subkind, ...(literal ? { text: fact.text } : {}),
        };
        const holders = (declarations.get(fact.filePath) ?? []).filter((declaration) => encloses(declaration, site));
        const owner = holders.sort((left, right) => right.location.line - left.location.line || right.location.column - left.location.column)[0] ?? modules.get(fact.filePath);
        entities.push(site);
        if (owner !== undefined)
            relations.push({ certainty: "syntax", from: owner.id, kind: "contains", location: site.location, provider, resolved: true, to: site.id });
    }
    return {
        ...tree,
        collected: new Set([...tree.collected, "site:literal", "site:test-module"]),
        entities: [...tree.entities, ...entities],
        relations: [...tree.relations, ...relations],
    };
};
exports.addRustSyntax = addRustSyntax;
const CARGO_FAMILIES = ["crates", "dependencies", "package:crate", "package:external", "extension", "extension:cargo-lint"];
/** Attach captured Cargo membership and dependency relations to the unified Rust provider output. */
const addRustCargo = (tree, cargo, cargoParserAvailable) => {
    if (!cargoParserAvailable)
        return tree;
    if (cargo === undefined)
        return tree;
    const crates = cargo.crates.map((crate) => ({
        attrs: {
            directory: crate.directory, externalDependencies: crate.external,
            hasLints: crate.hasLints, lintsInherited: crate.lintsInherited,
        },
        certainty: "syntax", id: (0, schema_1.idOf)("rust", "package", crate.manifest, crate.id, crate.line, 1), kind: "package",
        location: { column: 1, file: crate.manifest, line: crate.line }, name: crate.id, provider: "rust", qualifiedName: crate.id, subkind: "crate",
    }));
    const crateByKey = new Map(crates.map((crate) => [`${crate.location.file}\0${crate.name}`, crate]));
    const moduleByFile = new Map(tree.entities.filter(({ kind }) => kind === "module").map((module) => [module.location.file, module]));
    const memberships = new Map();
    for (const module of moduleByFile.values()) {
        const crate = cargo.crates.filter(({ directory }) => module.location.file.startsWith(directory ? `${directory}/` : ""))
            .sort((left, right) => right.directory.length - left.directory.length)[0];
        if (crate === undefined)
            continue;
        const crateEntity = crates.find(({ name, location }) => name === crate.id && location.file === crate.manifest);
        if (crateEntity !== undefined)
            memberships.set(module.id, crateEntity);
    }
    const relations = cargo.dependencies.flatMap((dependency) => {
        const from = crateByKey.get(`${dependency.fromManifest}\0${dependency.from}`);
        const to = crateByKey.get(`${dependency.toManifest}\0${dependency.to}`);
        return from === undefined || to === undefined ? [] : [{
                attrs: { dependencyKind: dependency.kind, ...(dependency.platform === undefined ? {} : { platform: dependency.platform }),
                    ...(dependency.optional === undefined ? {} : { optional: true, features: dependency.optional.features.join(",") }) },
                certainty: "syntax", from: from.id, kind: "crate-dependency", location: { column: 1, file: dependency.file, line: dependency.line },
                provider: "rust", resolved: true, to: to.id,
            }];
    });
    const externalPackages = new Map();
    for (const dependency of cargo.externalDependencies) {
        const from = crateByKey.get(`${dependency.fromManifest}\0${dependency.from}`);
        if (from === undefined)
            continue;
        let externalPackage = externalPackages.get(dependency.packageName);
        if (externalPackage === undefined) {
            externalPackage = {
                attrs: { declaredIn: dependency.fromManifest, external: true, packageName: dependency.packageName },
                certainty: "syntax", id: (0, schema_1.idOf)("rust", "package", "<external>", dependency.packageName, 1, 1), kind: "package",
                location: { column: 1, file: "<external>", line: 1 }, name: dependency.packageName, provider: "rust",
                qualifiedName: dependency.packageName, subkind: "external",
            };
            externalPackages.set(dependency.packageName, externalPackage);
        }
        relations.push({
            attrs: {
                alias: dependency.alias, dependencyKind: dependency.kind,
                ...(dependency.platform === undefined ? {} : { platform: dependency.platform }),
                ...(dependency.optional === undefined ? {} : { features: dependency.optional.features.join(","), optional: true }),
                targetName: dependency.packageName,
            },
            certainty: "syntax", external: true, from: from.id, kind: "crate-dependency",
            location: { column: 1, file: dependency.file, line: dependency.line }, provider: "rust", resolved: true, to: externalPackage.id,
        });
    }
    for (const [moduleId, crate] of memberships) {
        const module = tree.entities.find(({ id }) => id === moduleId);
        relations.push({ certainty: "syntax", from: crate.id, kind: "contains", location: module.location, provider: "rust", resolved: true, to: module.id });
    }
    const lintEntities = cargo.lints.map((lint) => {
        const scopeKey = lint.scope === "workspace" ? `workspace:${lint.tool}::${lint.lint}` : `crate:${lint.crate}:${lint.tool}::${lint.lint}`;
        const entity = {
            attrs: {
                ...(lint.crate === undefined ? {} : { crate: lint.crate }),
                inherited: lint.inherited, level: lint.level, lint: lint.lint,
                ...(lint.priority === undefined ? {} : { priority: lint.priority }),
                scope: lint.scope, tool: lint.tool,
            },
            certainty: "syntax", id: (0, schema_1.idOf)("rust", "extension", lint.manifest, scopeKey, lint.line, 1), kind: "extension",
            location: { column: 1, file: lint.manifest, line: lint.line }, name: lint.lint, provider: "rust",
            qualifiedName: `${lint.tool}::${lint.lint}`, subkind: "cargo-lint",
        };
        if (lint.scope === "crate" && lint.crate !== undefined) {
            const crateEntity = crateByKey.get(`${lint.manifest}\0${lint.crate}`);
            if (crateEntity !== undefined) {
                relations.push({ certainty: "syntax", from: crateEntity.id, kind: "contains", location: entity.location, provider: "rust", resolved: true, to: entity.id });
            }
        }
        return entity;
    });
    const cargoLimits = cargo.limits.map((limit) => ({
        detail: limit.detail, kind: limit.kind,
        location: { file: limit.file, ...(limit.line === undefined ? {} : { line: limit.line }) }, provider: "rust",
    }));
    const limitFamilies = new Map(tree.limitFamilies ?? []);
    for (const limit of cargoLimits)
        limitFamilies.set(limit, [...CARGO_FAMILIES]);
    return {
        ...tree,
        collected: new Set([...tree.collected, ...CARGO_FAMILIES]),
        entities: [...tree.entities.map((entity) => {
                const crate = memberships.get(entity.id);
                return crate === undefined || entity.kind !== "module" ? entity : { ...entity, attrs: { ...entity.attrs, crate: crate.name, crateId: crate.id } };
            }), ...crates, ...externalPackages.values(), ...lintEntities],
        limits: [...tree.limits, ...cargoLimits],
        limitFamilies,
        relations: [...tree.relations, ...relations],
    };
};
exports.addRustCargo = addRustCargo;
