/** Purpose: Turn TypeScript call-literal facts into site entities and containment relations. */
import { siteIdOf, type Entity, type Location, type Relation } from "./schema";

import type { CallLiteralFact, SymbolDeclarationRef } from "../querying/source-tree-facts";

const spanOf = (file: string, fact: { line: number; column: number; endLine?: number; endColumn?: number }): Location => ({
  column: fact.column, file, line: fact.line,
  ...(fact.endLine === undefined ? {} : { endColumn: fact.endColumn, endLine: fact.endLine }),
});

export const normaliseSourceTreeLiterals = (
  facts: readonly CallLiteralFact[],
  ownerOf: (owner: SymbolDeclarationRef, filePath: string) => Entity | undefined,
  entities: Entity[],
  relations: Relation[],
): void => {
  for (const fact of facts) {
    const location = spanOf(fact.filePath, fact.location);
    const site: Entity = {
      attrs: {
        call: siteIdOf("typescript", fact.callKind, fact.filePath, fact.callLocation.line, fact.callLocation.column,
          fact.callLocation.endLine, fact.callLocation.endColumn),
        callee: fact.callee, argument: fact.argument,
        ...(fact.property === undefined ? {} : { property: fact.property }),
      },
      certainty: "syntax", id: siteIdOf("typescript", "literal", fact.filePath, fact.location.line, fact.location.column,
        fact.location.endLine, fact.location.endColumn),
      kind: "site", location, provider: "typescript", subkind: "literal", text: fact.value,
    };
    entities.push(site);
    const owner = ownerOf(fact.owner, fact.filePath);
    if (owner !== undefined) relations.push({
      certainty: "syntax", from: owner.id, kind: "contains", location, provider: "typescript", resolved: true, to: site.id,
    });
  }
};
