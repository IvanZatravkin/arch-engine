/** Purpose: Expose consumer-configured, verdict-free style syntax facts. */
import {
  collectStyleDefinitions,
  styleCapabilitySignature,
  stylePropertySignature,
  type StyleDefinitionFact,
  type StylePropertyOrigin,
  type StyleQueryConfig,
} from "./style/values";

import { engineExtension } from "../engine/extensions";
import { idOf, siteIdOf, type Entity, type Limit, type LimitScope, type Relation } from "../engine/schema";
import { defineFactKey, isRuntimeModule, requireQuerySession, type FactQuery } from "./index";

const nonBlank = (value: string): boolean => value.trim().length > 0;

const createStyleQuery = (config: StyleQueryConfig): FactQuery<StyleDefinitionFact> => {
  if (!nonBlank(config.id)) throw new Error("Style query id must be non-empty.");
  if (
    config.factories.length === 0 ||
    config.factories.some(({ exportName, packageName }) =>
      !nonBlank(exportName) || !nonBlank(packageName))
  )
    throw new Error("Style query factories must declare package and export names.");
  if (config.jsxAttributes?.some(({ helper, name }) =>
    !nonBlank(name) ||
    (helper !== undefined && (!nonBlank(helper.exportName) || !nonBlank(helper.packageName)))) === true)
    throw new Error("Style query JSX attributes must declare names and complete helper selectors.");
  const key = defineFactKey<StyleDefinitionFact>(config.id);
  return {
    ...(config.isSelector === undefined ? { cacheKey: JSON.stringify(["style-query-v2", config.id, config.factories, config.jsxAttributes ?? []]) } : {}),
    key,
    collect: (context) => {
      const production = new Set(
        context.sourceModules
          .filter(({ kind }) => isRuntimeModule(kind))
          .map(({ filePath }) => filePath),
      );
      return collectStyleDefinitions(requireQuerySession(context), production, context.rootDirectory, config);
    },
  };
};

export { createStyleQuery, styleCapabilitySignature, stylePropertySignature };
export type {
  StyleAttributeSelector,
  StyleDefinitionFact,
  StylePropertyFact,
  StyleQueryConfig,
  StylePropertyOrigin,
  StyleScalar,
  StyleSelectorPredicate,
} from "./style/values";

/** Adds the selected style facts to the shared entity store without assigning consumer policy. */
export const styleProvenanceExtension = (config: StyleQueryConfig) => {
  const query = createStyleQuery(config);
  const stableOptions = config.isSelector === undefined
    ? JSON.stringify([config.id, config.factories, config.jsxAttributes ?? []])
    : undefined;
  return engineExtension(query, (facts, base) => {
    const entities: Entity[] = [];
    const relations: Relation[] = [];
    const limits: Limit[] = [];
    const limitScopes = new Map<Limit, LimitScope>();
    for (const fact of facts) {
      const ownerId = idOf("typescript", "extension", fact.filePath, `${config.id}:${fact.symbol}`, fact.line, fact.column);
      const propertyIds: string[] = [];
      const propertyLocations = new Map<string, StylePropertyOrigin>();
      const owner: Entity = {
        certainty: "syntax" as const,
        id: ownerId,
        kind: "extension" as const,
        location: { column: fact.column, endColumn: fact.endColumn, endLine: fact.endLine, file: fact.filePath, line: fact.line },
        name: fact.symbol,
        provider: "typescript",
        subkind: "style-definition",
      };
      entities.push(owner);
      relations.push({
        certainty: "syntax",
        from: idOf("typescript", "module", fact.filePath, "<module>", 1, 1),
        kind: "contains",
        location: owner.location,
        provider: "typescript",
        resolved: true,
        to: ownerId,
      });
      for (const property of fact.properties) {
        const { column, endColumn, endLine, filePath, line } = property.origin;
        const pathKey = `${ownerId}:${property.selectors.join("/")}:${property.producers.join(",")}:${property.inputs.join(",")}:${property.producerOccurrences.map(({ filePath: file, line: atLine, column: atColumn }) => `${file}:${atLine}:${atColumn}`).join(",")}`;
        const id = `${siteIdOf("typescript", "style-property", filePath, line, column, endLine, endColumn)}:${encodeURIComponent(pathKey)}`;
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
          certainty: "syntax" as const,
          id,
          kind: "site" as const,
          location: { column, endColumn, endLine, file: filePath, line },
          name: property.name,
          provider: "typescript",
          subkind: "style-property",
          text: property.value,
        });
        relations.push({
          certainty: "syntax" as const,
          from: ownerId,
          kind: "contains" as const,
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
          } else {
            const limit: Limit = { detail: `Style producer ${property.producers[index] ?? target.filePath} is outside the collected declaration scope`, kind: "not-collected",
              location: { column, file: filePath, line }, provider: "typescript" };
            limits.push(limit);
            limitScopes.set(limit, { families: ["relation:style-origin"], subjects: [id] });
          }
        }
      }
      for (const origin of fact.unknownValues) {
        const limit: Limit = {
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
        const limit: Limit = {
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
