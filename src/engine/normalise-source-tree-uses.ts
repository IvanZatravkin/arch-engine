/** Purpose: Normalise Rust use-site facts into site:use entities and imports/re-exports relations. */
import type { SourceDeclarationFact, RustUseSiteFact } from "../querying/source-tree-facts";

import { siteIdOf, type Entity, type Location, type Relation } from "./schema";

const spanOf = (file: string, fact: { line: number; column: number; endLine?: number; endColumn?: number }): Location => ({
  column: fact.column, file, line: fact.line,
  ...(fact.endLine === undefined ? {} : { endColumn: fact.endColumn, endLine: fact.endLine }),
});

const encloses = ({ location: outer }: Entity, inner: Location): boolean =>
  outer.endLine !== undefined && outer.endColumn !== undefined &&
  (outer.line < inner.line || (outer.line === inner.line && outer.column <= inner.column)) &&
  (outer.endLine > inner.line || (outer.endLine === inner.line && outer.endColumn > inner.column));

/** Emit `site:use` entities, enclosing `contains` edges, and cross-file `imports`/`re-exports` relations. */
export const normaliseRustUses = (
  rustUses: readonly RustUseSiteFact[],
  modules: ReadonlyMap<string, Entity>,
  entityFor: ReadonlyMap<SourceDeclarationFact, Entity>,
  resolvedCertainty: "compiler" | "syntax",
  entities: Entity[],
  relations: Relation[],
): void => {
  const provider = "rust";
  const declarationsByFile = new Map<string, Entity[]>();
  for (const entity of entityFor.values()) {
    if (entity.kind !== "declaration") continue;
    declarationsByFile.set(entity.location.file, [...(declarationsByFile.get(entity.location.file) ?? []), entity]);
  }
  const seenUseSites = new Map<string, Entity>();
  for (const use of rustUses) {
    const location = spanOf(use.filePath, use);
    const siteId = siteIdOf(provider, "use", use.filePath, use.line, use.column, use.endLine, use.endColumn);
    let site = seenUseSites.get(siteId);
    if (site === undefined) {
      site = {
        attrs: {
          importKind: use.kind, inCfgTest: use.inCfgTest,
          ...(use.inlinePath === true ? { inlinePath: true } : {}),
          resolution: use.resolution,
          resolved: use.resolution !== "unresolved" && use.resolution !== "unparsed",
          specifier: use.specifier, targetPath: use.rawPath,
          ...(use.resolution === "external" ? { external: true } : {}),
          ...(use.crateName === undefined ? {} : { crateName: use.crateName }),
          ...(use.targetFile === undefined ? {} : { targetFile: use.targetFile }),
        },
        certainty: "syntax", id: siteId, kind: "site", location, provider, subkind: "use", text: use.rawPath,
      };
      seenUseSites.set(siteId, site);
      entities.push(site);
      const holders = (declarationsByFile.get(use.filePath) ?? []).filter((declaration) => encloses(declaration, location));
      const owner = holders.sort((left, right) => right.location.line - left.location.line || right.location.column - left.location.column)[0] ?? modules.get(use.filePath);
      if (owner !== undefined) {
        relations.push({ certainty: "syntax", from: owner.id, kind: "contains", location: site.location, provider, resolved: true, to: site.id });
      }
    }
    if ((use.resolution !== "local" && use.resolution !== "unverified") || use.targetFile === undefined || use.targetFile === use.filePath) continue;
    const from = modules.get(use.filePath);
    if (from === undefined) continue;
    const to = modules.get(use.targetFile);
    relations.push({
      attrs: {
        importKind: use.kind, specifier: use.specifier, targetFile: use.targetFile,
        ...(use.targetName === undefined ? {} : { targetName: use.targetName }), targetPath: use.rawPath, typeOnly: false,
      },
      certainty: resolvedCertainty, from: from.id, kind: use.kind === "re-export" ? "re-exports" : "imports",
      location: { column: use.declarationColumn, file: use.filePath, line: use.declarationLine },
      provider, resolved: true, site: site.id, ...(to === undefined ? { toText: use.targetFile } : { to: to.id }),
    });
  }
};
