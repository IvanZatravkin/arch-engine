/** Purpose: Normalise tree-sitter file facts into engine module, declaration, member, and site entities. */
import path from "node:path";

import { idOf, siteIdOf, type Entity, type Limit, type LimitScope, type Relation } from "../engine/schema";
import type { ProviderOutput } from "../engine/store";

import type {
  TreeSitterDefinitionFact, TreeSitterFileFacts, TreeSitterParentRef, TreeSitterScopeResolver,
} from "./types";

const COLLECTED_FAMILIES = ["module", "declaration", "member", "site", "site:call", "site:import", "site:literal"] as const;
const PARSE_ERROR_FAMILIES = ["module", "declaration", "member", "site", "site:call", "site:import", "site:literal"] as const;

const moduleEntity = (provider: string, file: string): Entity => ({
  certainty: "syntax", id: idOf(provider, "module", file, "<module>", 1, 1), kind: "module",
  location: { column: 1, file, line: 1 }, name: path.posix.basename(file), provider, qualifiedName: file, subkind: "source",
});

const parentEntityId = (provider: string, file: string, parent: TreeSitterParentRef): string =>
  idOf(provider, parent.entityKind, file, parent.qualifiedName, parent.line, parent.column);

export const normaliseTreeSitter = (
  provider: string,
  fileFacts: readonly TreeSitterFileFacts[],
  universe: readonly string[],
  files: Readonly<Record<string, string>>,
  resolver?: TreeSitterScopeResolver,
): ProviderOutput => {
  const entities: Entity[] = [];
  const relations: Relation[] = [];
  const limits: Limit[] = [];
  const limitFamilies = new Map<Limit, readonly string[]>();
  const limitScopes = new Map<Limit, LimitScope>();
  const orphanReceiverMethods: { readonly file: string; readonly limit: Limit; readonly owners: readonly string[] }[] = [];
  const parseErrorFamilies = resolver === undefined
    ? PARSE_ERROR_FAMILIES
    : [...new Set([...PARSE_ERROR_FAMILIES, ...resolver.collectedFamilies])];

  const capturedFiles = new Set(fileFacts.map(({ file }) => file));
  for (const file of universe) {
    if (capturedFiles.has(file)) entities.push(moduleEntity(provider, file));
  }
  const modules = new Map(entities.map((entity) => [entity.location.file, entity]));

  const goTypes = new Map<string, TreeSitterDefinitionFact[]>();
  if (provider === "go") {
    for (const { facts, file, packageName } of fileFacts) {
      if (packageName === undefined) continue;
      for (const fact of facts) {
        if (fact.kind !== "definition" || fact.entityKind !== "declaration" || fact.parent !== undefined || fact.subkind !== "type") continue;
        const key = `${path.posix.dirname(file)}\0${packageName}\0${fact.name}`;
        const declarations = goTypes.get(key) ?? [];
        declarations.push(fact);
        goTypes.set(key, declarations);
      }
    }
  }

  for (const { error, facts, file, packageName } of fileFacts) {
    if (error !== undefined) {
      const limit: Limit = { detail: error, kind: "parse-error", location: { file }, provider };
      limits.push(limit);
      limitFamilies.set(limit, parseErrorFamilies);
    }

    const moduleId = modules.get(file)?.id;
    const topLevelByName = new Map<string, TreeSitterDefinitionFact[]>();
    for (const fact of facts) {
      if (fact.kind === "definition" && fact.entityKind === "declaration" && fact.parent === undefined) {
        const list = topLevelByName.get(fact.name) ?? [];
        list.push(fact);
        topLevelByName.set(fact.name, list);
      }
    }

    for (const fact of facts) {
      if (fact.kind === "definition") {
        const id = idOf(provider, fact.entityKind, file, fact.qualifiedName, fact.location.line, fact.location.column);
        entities.push({
          ...(fact.entityKind === "member" ? { attrs: { qualifiedName: fact.qualifiedName } } : {}),
          certainty: "syntax", id, kind: fact.entityKind, location: fact.location, name: fact.name,
          ...(fact.exported === undefined ? {} : { exported: fact.exported }),
          provider, qualifiedName: fact.qualifiedName, subkind: fact.subkind,
        });
        let fromId = fact.parent === undefined ? undefined : parentEntityId(provider, file, fact.parent);
        if (fromId === undefined && fact.ownerName !== undefined && provider === "go") {
          const key = packageName === undefined ? undefined : `${path.posix.dirname(file)}\0${packageName}\0${fact.ownerName}`;
          const packageOwners = key === undefined
            ? (topLevelByName.get(fact.ownerName) ?? []).filter(({ subkind }) => subkind === "type")
            : goTypes.get(key) ?? [];
          const ownerIds = packageOwners.map((owner) =>
            idOf(provider, owner.entityKind, owner.location.file, owner.qualifiedName, owner.location.line, owner.location.column));
          if (packageOwners.length === 1) {
            fromId = ownerIds[0];
          } else {
            const limit: Limit = {
              detail: `Go receiver method '${fact.ownerName}.${fact.name}' in '${file}' has no unique receiver declaration in its package directory`,
              kind: "not-collected", location: fact.location, provider,
            };
            limits.push(limit);
            orphanReceiverMethods.push({ file, limit, owners: ownerIds });
          }
        } else if (fromId === undefined && fact.ownerName !== undefined) {
          const owners = topLevelByName.get(fact.ownerName);
          if (owners?.length === 1) {
            const owner = owners[0]!;
            fromId = idOf(provider, owner.entityKind, file, owner.qualifiedName, owner.location.line, owner.location.column);
          }
        }
        const resolvedParent = fromId ?? moduleId;
        if (resolvedParent !== undefined) {
          relations.push({
            certainty: "syntax", from: resolvedParent, kind: "contains", location: fact.location,
            provider, resolved: true, to: id,
          });
        }
        continue;
      }

      const id = siteIdOf(
        provider, fact.subkind, file, fact.location.line, fact.location.column,
        fact.location.endLine, fact.location.endColumn,
      );
      entities.push({
        ...(fact.receiver === undefined ? {} : { attrs: { receiver: fact.receiver } }),
        certainty: "syntax", id, kind: "site", location: fact.location,
        ...(fact.name === undefined ? {} : { name: fact.name }),
        provider, subkind: fact.subkind, text: fact.text,
      });
      const resolvedParent = fact.parent === undefined ? moduleId : parentEntityId(provider, file, fact.parent);
      if (resolvedParent !== undefined) {
        relations.push({
          certainty: "syntax", from: resolvedParent, kind: "contains", location: fact.location,
          provider, resolved: true, to: id,
        });
      }
    }
  }

  for (const { file, limit, owners } of orphanReceiverMethods) {
    const subjects = [...owners];
    const module = modules.get(file);
    if (module) subjects.push(module.id);
    limitScopes.set(limit, { families: ["member"], subjects });
  }

  const resolverOutput = resolver?.resolve({ files, fileFacts, entities, modulesByFile: modules, provider });
  if (resolverOutput !== undefined) {
    relations.push(...resolverOutput.relations);
    for (const relation of resolverOutput.relations) {
      if (relation.kind !== "imports" || relation.resolved || relation.external === true) continue;
      const limit: Limit = {
        detail: typeof relation.attrs?.detail === "string" ? relation.attrs.detail : `unresolved import '${relation.toText ?? ""}'`,
        kind: "unresolved-import", location: relation.location, provider, relation: "imports",
      };
      limits.push(limit);
      limitFamilies.set(limit, ["imports"]);
    }
  }

  return {
    collected: new Set([
      ...COLLECTED_FAMILIES,
      ...(resolver?.collectedFamilies ?? []),
      ...(resolverOutput?.collected ?? []),
    ]),
    entities,
    limitFamilies,
    limitScopes,
    limits,
    provider,
    relations,
    universe,
  };
};
