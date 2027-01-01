"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.styleProvenanceExtension = exports.stylePropertySignature = exports.styleCapabilitySignature = exports.createStyleQuery = void 0;
/** Purpose: Expose consumer-configured, verdict-free style syntax facts. */
const values_1 = require("./style/values");
Object.defineProperty(exports, "styleCapabilitySignature", { enumerable: true, get: function () { return values_1.styleCapabilitySignature; } });
Object.defineProperty(exports, "stylePropertySignature", { enumerable: true, get: function () { return values_1.stylePropertySignature; } });
const extensions_1 = require("../engine/extensions");
const schema_1 = require("../engine/schema");
const index_1 = require("./index");
const nonBlank = (value) => value.trim().length > 0;
const createStyleQuery = (config) => {
    if (!nonBlank(config.id))
        throw new Error("Style query id must be non-empty.");
    if (config.factories.length === 0 ||
        config.factories.some(({ exportName, packageName }) => !nonBlank(exportName) || !nonBlank(packageName)))
        throw new Error("Style query factories must declare package and export names.");
    if (config.jsxAttributes?.some(({ helper, name }) => !nonBlank(name) ||
        (helper !== undefined && (!nonBlank(helper.exportName) || !nonBlank(helper.packageName)))) === true)
        throw new Error("Style query JSX attributes must declare names and complete helper selectors.");
    const key = (0, index_1.defineFactKey)(config.id);
    return {
        ...(config.isSelector === undefined ? { cacheKey: JSON.stringify(["style-query-v2", config.id, config.factories, config.jsxAttributes ?? []]) } : {}),
        key,
        collect: (context) => {
            const production = new Set(context.sourceModules
                .filter(({ kind }) => (0, index_1.isRuntimeModule)(kind))
                .map(({ filePath }) => filePath));
            return (0, values_1.collectStyleDefinitions)((0, index_1.requireQuerySession)(context), production, context.rootDirectory, config);
        },
    };
};
exports.createStyleQuery = createStyleQuery;
/** Adds the selected style facts to the shared entity store without assigning consumer policy. */
const styleProvenanceExtension = (config) => {
    const query = createStyleQuery(config);
    const stableOptions = config.isSelector === undefined
        ? JSON.stringify([config.id, config.factories, config.jsxAttributes ?? []])
        : undefined;
    return (0, extensions_1.engineExtension)(query, (facts, base) => {
        const entities = [];
        const relations = [];
        const limits = [];
        const limitScopes = new Map();
        for (const fact of facts) {
            const ownerId = (0, schema_1.idOf)("typescript", "extension", fact.filePath, `${config.id}:${fact.symbol}`, fact.line, fact.column);
            const propertyIds = [];
            const propertyLocations = new Map();
            const owner = {
                certainty: "syntax",
                id: ownerId,
                kind: "extension",
                location: { column: fact.column, endColumn: fact.endColumn, endLine: fact.endLine, file: fact.filePath, line: fact.line },
                name: fact.symbol,
                provider: "typescript",
                subkind: "style-definition",
            };
            entities.push(owner);
            relations.push({
                certainty: "syntax",
                from: (0, schema_1.idOf)("typescript", "module", fact.filePath, "<module>", 1, 1),
                kind: "contains",
                location: owner.location,
                provider: "typescript",
                resolved: true,
                to: ownerId,
            });
            for (const property of fact.properties) {
                const { column, endColumn, endLine, filePath, line } = property.origin;
                const pathKey = `${ownerId}:${property.selectors.join("/")}:${property.producers.join(",")}:${property.inputs.join(",")}:${property.producerOccurrences.map(({ filePath: file, line: atLine, column: atColumn }) => `${file}:${atLine}:${atColumn}`).join(",")}`;
                const id = `${(0, schema_1.siteIdOf)("typescript", "style-property", filePath, line, column, endLine, endColumn)}:${encodeURIComponent(pathKey)}`;
                propertyIds.push(id);
                propertyLocations.set(id, property.origin);
                const literal = property.literalValue;
                entities.push({
                    attrs: {
                        declarationScope: property.declarationScope,
                        inputs: property.inputs.join(","),
                        ...(literal === undefined ? {} : { literalType: literal === null ? "null" : typeof literal, literalValue: literal === null ? "null" : literal }),
                        name: property.name,
                        producers: property.producers.join(","),
                        selectors: property.selectors.join("/"),
                        valueSignature: property.valueSignature,
                    },
                    certainty: "syntax",
                    id,
                    kind: "site",
                    location: { column, endColumn, endLine, file: filePath, line },
                    name: property.name,
                    provider: "typescript",
                    subkind: "style-property",
                    text: property.value,
                });
                relations.push({
                    certainty: "syntax",
                    from: ownerId,
                    kind: "contains",
                    location: { column, endColumn, endLine, file: filePath, line },
                    provider: "typescript",
                    resolved: true,
                    to: id,
                });
                for (const [index, target] of property.producerTargets.entries()) {
                    const declaration = base.entities.find((entity) => entity.provider === "typescript" &&
                        (entity.kind === "declaration" || entity.kind === "member") && entity.location.file === target.filePath &&
                        entity.location.line === target.line && entity.location.column === target.column);
                    if (declaration !== undefined) {
                        relations.push({ certainty: "compiler", from: id, kind: "style-origin", location: { column, endColumn, endLine, file: filePath, line },
                            provider: "typescript", resolved: true, to: declaration.id });
                    }
                    else {
                        const limit = { detail: `Style producer ${property.producers[index] ?? target.filePath} is outside the collected declaration scope`, kind: "not-collected",
                            location: { column, file: filePath, line }, provider: "typescript" };
                        limits.push(limit);
                        limitScopes.set(limit, { families: ["relation:style-origin"], subjects: [id] });
                    }
                }
            }
            for (const origin of fact.unknownValues) {
                const limit = {
                    detail: `Style property value at ${origin.filePath}:${origin.line}:${origin.column} is not a known scalar`,
                    kind: "not-collected",
                    location: { file: origin.filePath, line: origin.line, column: origin.column },
                    provider: "typescript",
                };
                limits.push(limit);
                const affectedProperties = propertyIds.filter((id) => {
                    const propertyLocation = propertyLocations.get(id);
                    return propertyLocation !== undefined && propertyLocation.filePath === origin.filePath &&
                        propertyLocation.line === origin.line && propertyLocation.column === origin.column;
                });
                limitScopes.set(limit, { families: ["style:literal-value"], subjects: affectedProperties });
            }
            if (fact.unresolved.length > 0) {
                const limit = {
                    detail: `Style definition ${fact.id} has unresolved producers or expressions: ${fact.unresolved.join(", ")}`,
                    kind: "not-collected",
                    location: { file: fact.filePath, line: fact.line },
                    provider: "typescript",
                };
                limits.push(limit);
                limitScopes.set(limit, { families: ["site:style-property", "relation:style-origin"], subjects: [ownerId, ...propertyIds] });
            }
        }
        return { entities, families: ["extension:style-definition", "site:style-property", "relation:style-origin", "style:literal-value"], limitScopes, limits, relations };
    }, stableOptions === undefined ? undefined : `style-provenance-v2:${stableOptions}`);
};
exports.styleProvenanceExtension = styleProvenanceExtension;
