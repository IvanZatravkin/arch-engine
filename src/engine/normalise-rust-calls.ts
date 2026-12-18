/** Purpose: Turn Rust call-resolution facts into queryable call relations. */
import type { RustCallResolutionFact } from "../rust/call-resolution.js";

import type { Entity, Relation } from "./schema";

const locationKey = (file: string, endLine: number, endColumn: number): string => `${file}:${endLine}:${endColumn}`;

const relation = (
  site: Entity,
  text: string,
  resolved: boolean,
  attrs: Relation["attrs"],
  target?: string,
  external = false,
): Relation => ({
  attrs, certainty: "syntax", from: site.id, kind: "calls", location: site.location, provider: "rust", resolved,
  ...(external ? { external: true } : {}), ...(target === undefined ? { toText: text } : { to: target }),
});

/** Appends one relation for each Rust call site, including calls whose path cannot be proven. */
export const normaliseRustCalls = (
  facts: readonly RustCallResolutionFact[],
  entities: readonly Entity[],
  relations: Relation[],
): void => {
  const byPosition = new Map(facts.map((fact) => [locationKey(fact.file, fact.endLine, fact.endColumn), fact]));
  const targetsByFile = new Map<string, { readonly declarations: Map<string, Entity[]>; module?: Entity }>();
  for (const entity of entities) {
    if (entity.provider !== "rust" || !["declaration", "member", "module"].includes(entity.kind)) continue;
    const fileTargets = targetsByFile.get(entity.location.file) ?? { declarations: new Map<string, Entity[]>() };
    if (entity.kind === "module") fileTargets.module ??= entity;
    else if (entity.name !== undefined) {
      const named = fileTargets.declarations.get(entity.name) ?? [];
      named.push(entity);
      fileTargets.declarations.set(entity.name, named);
    }
    targetsByFile.set(entity.location.file, fileTargets);
  }
  for (const site of entities) {
    if (site.kind !== "site" || site.provider !== "rust" || site.subkind !== "call") continue;
    const text = site.text ?? site.name ?? "";
    const endLine = site.location.endLine;
    const endColumn = site.location.endColumn;
    const fact = endLine === undefined || endColumn === undefined
      ? undefined : byPosition.get(locationKey(site.location.file, endLine, endColumn));
    if (fact === undefined) {
      relations.push(relation(site, text, false, { reason: "unresolved" }));
      continue;
    }
    if (fact.outcome === "external") {
      relations.push(relation(site, fact.text, true, {
        reason: "external", ...(fact.detail === undefined ? {} : { detail: fact.detail }),
      }, undefined, true));
      continue;
    }
    if (fact.outcome !== "resolved" || fact.targetFile === undefined || fact.targetName === undefined) {
      relations.push(relation(site, fact.text, false, {
        reason: fact.outcome, ...(fact.detail === undefined ? {} : { detail: fact.detail }),
        ...(fact.outcome === "dispatch" && fact.methodName ? { calleeName: fact.methodName } : {}),
        ...(fact.candidateCount === undefined ? {} : { candidateCount: fact.candidateCount }),
      }));
      continue;
    }
    const targetFile = targetsByFile.get(fact.targetFile);
    const targets = targetFile?.declarations.get(fact.targetName) ?? [];
    if (targets.length === 1) {
      const target = targets[0]!;
      relations.push(relation(site, fact.text, true, {
        targetFile: fact.targetFile, targetName: fact.targetName,
        targetQualifiedName: target.qualifiedName ?? target.name ?? fact.targetName,
      }, target.id));
      continue;
    }
    if (targets.length > 1) {
      relations.push(relation(site, fact.text, false, {
        reason: "ambiguous", candidateCount: targets.length,
        ...(fact.detail === undefined ? {} : { detail: fact.detail }),
      }));
      continue;
    }
    const targetModule = targetFile?.module;
    relations.push(targetModule === undefined
      ? relation(site, fact.text, false, { reason: "unresolved", ...(fact.detail === undefined ? {} : { detail: fact.detail }) })
      : relation(site, fact.text, true, { targetFile: fact.targetFile, targetName: fact.targetName }, targetModule.id));
  }
};
