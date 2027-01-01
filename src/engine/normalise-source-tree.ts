/** Purpose: Turn one provider's source-tree facts into entities and relations, the same way for every language. */
import path from "node:path";

import type { collectImportTree } from "../querying/source-tree";
import type { ReviewSourceTree } from "../querying/typescript-evidence";
import type { DeclarationRef, SourceDeclarationFact, SourceModuleFact, SourceTreeFacts, SymbolDeclarationRef, SymbolRelationKind } from "../querying/source-tree-facts";

import { idOf, siteIdOf, type Attrs, type Entity, type Limit, type LimitScope, type Location, type Relation, type RelationKind } from "./schema";
import { normaliseRustUses } from "./normalise-source-tree-uses";
import { normaliseSourceTreeLiterals } from "./normalise-source-tree-literals";
import type { ProviderOutput } from "./store";

export type Language = "rust" | "typescript";

const siteRelations: Readonly<Record<SymbolRelationKind, RelationKind>> = {
  call: "calls",
  construct: "constructs",
  jsx: "jsx",
  reference: "references",
  "type-reference": "type-references",
};

const spanOf = (file: string, fact: { line: number; column: number; endLine?: number; endColumn?: number }): Location => ({
  column: fact.column, file, line: fact.line,
  ...(fact.endLine === undefined ? {} : { endColumn: fact.endColumn, endLine: fact.endLine }),
});

const keyOf = (file: string, ref: Pick<DeclarationRef, "name" | "qualifiedName">): string => `${file}#${ref.qualifiedName ?? ref.name}`;

const rustModuleAttrs = (mod: SourceModuleFact): Attrs => ({
  allReachableViaCfgTest: mod.allReachableViaCfgTest ?? false,
  ...(mod.crateRootKind === undefined ? {} : { crateRootKind: mod.crateRootKind }),
  declaresModules: mod.ast.declaresModules ?? false,
  ...(mod.ast.impureBarrelLine === undefined ? {} : { impureBarrelLine: mod.ast.impureBarrelLine }),
  isCrateRoot: mod.isCrateRoot ?? false,
  passThrough: mod.ast.passThrough,
  ...(mod.modulePath === undefined ? {} : { modulePath: mod.modulePath }),
});

type Tree = ReviewSourceTree | ReturnType<typeof collectImportTree>;

const familiesOf = (language: Language, tree: SourceTreeFacts | undefined): ReadonlySet<string> => new Set([
  "module", ...(tree ? ["declaration"] : []), "imports",
  ...(language === "typescript" ? [...(tree ? ["heritage"] : []), "package:external", "site:import"] : []),
  ...(language === "rust" ? ["rust:module", ...(tree?.rustUses === undefined ? [] : ["site:use"])] : []),
  ...(tree?.symbolRelations === undefined ? [] : ["member", "site", ...(language === "typescript" ? ["site:literal"] : []),
    ...Object.keys(siteRelations).map((kind) => `site:${kind}`),
    ...Object.values(siteRelations).map((kind) => `relation:${kind}`)]),
]);

export const normaliseSourceTree = (language: Language, tree: Tree): ProviderOutput => {
  const full = "declarations" in tree ? tree : undefined;
  const provider = language;
  const resolvedCertainty = language === "typescript" ? "compiler" : "syntax";
  const entities: Entity[] = [];
  const relations: Relation[] = [];
  const contain = (parent: Entity, child: Entity): void => {
    relations.push({ certainty: "syntax", from: parent.id, kind: "contains", location: child.location, provider, resolved: true, to: child.id });
  };

  const modules = new Map<string, Entity>();
  for (const mod of tree.modules) {
    const { filePath, kind } = mod;
    const module: Entity = {
      ...(language === "rust" && "ast" in mod ? { attrs: rustModuleAttrs(mod) } : {}),
      certainty: "syntax", id: idOf(provider, "module", filePath, "<module>", 1, 1), kind: "module",
      location: { column: 1, file: filePath, line: 1 }, name: path.posix.basename(filePath), provider, qualifiedName: filePath, subkind: kind,
    };
    modules.set(filePath, module);
    entities.push(module);
  }

  const byKey = new Map<string, Entity[]>();
  const declared = (fact: SourceDeclarationFact): Entity => {
    const kind = fact.kind === "member" ? "member" : "declaration";
    const qualifiedName = fact.qualifiedName ?? fact.name;
    return {
      certainty: "syntax", exported: fact.exported,
      id: idOf(provider, kind, fact.filePath, qualifiedName, fact.identityLine ?? fact.line, fact.identityColumn ?? fact.column),
      kind, location: spanOf(fact.filePath, fact), name: fact.name, provider,
      ...(fact.qualifiedName === undefined ? {} : { qualifiedName: fact.qualifiedName }), subkind: fact.kind,
    };
  };
  const parentOf = (fact: SourceDeclarationFact): Entity | undefined => {
    for (let name = fact.qualifiedName; name?.includes("."); ) {
      name = name.slice(0, name.lastIndexOf("."));
      const found = byKey.get(`${fact.filePath}#${name}`)?.[0];
      if (found !== undefined) return found;
    }
    return modules.get(fact.filePath);
  };
  // The synthetic `<module>` owner stands for file-level code; the module entity already is that.
  const facts = (full?.declarations ?? []).filter(({ kind, name }) => !(kind === "module" && name === "<module>"));
  const entityFor = new Map<SourceDeclarationFact, Entity>();
  for (const fact of facts) {
    const entity = declared(fact);
    entityFor.set(fact, entity);
    entities.push(entity);
    byKey.set(keyOf(fact.filePath, fact), [...(byKey.get(keyOf(fact.filePath, fact)) ?? []), entity]);
  }
  for (const fact of facts) {
    const parent = parentOf(fact);
    if (parent !== undefined) contain(parent, entityFor.get(fact)!);
  }

  const entityOf = (ref: DeclarationRef & { line?: number; column?: number }): Entity | undefined => {
    const candidates = byKey.get(keyOf(ref.filePath, ref)) ?? [];
    return candidates.find(({ location }) => ref.line === undefined || (location.line === ref.line && location.column === ref.column)) ?? candidates[0];
  };

  const ownerOf = (source: SymbolDeclarationRef, filePath: string): Entity | undefined =>
    source.kind === "module" && source.name === "<module>" ? modules.get(filePath) : entityOf(source) ?? modules.get(filePath);

  for (const relation of full?.symbolRelations ?? []) {
    const { evidence, kind, source } = relation;
    const owner = ownerOf(source, evidence.filePath);
    const location = spanOf(evidence.filePath, evidence);
    const resolved = relation.target !== undefined;
    const site: Entity = {
      attrs: { resolved, ...(relation.external === true ? { external: true } : {}) },
      certainty: "syntax", id: siteIdOf(provider, kind, evidence.filePath, evidence.line, evidence.column, evidence.endLine, evidence.endColumn),
      kind: "site", location, provider, subkind: kind,
      text: relation.operandText ?? relation.targetText,
    };
    entities.push(site);
    if (owner !== undefined) contain(owner, site);
    const target = relation.target === undefined ? undefined : relation.external === true ? undefined : entityOf(relation.target);
    const targetName = relation.target?.name ?? relation.targetText;
    relations.push({
      attrs: { targetName: targetName ?? "", ...(relation.target === undefined ? {} : { targetFile: relation.target.filePath }) },
      certainty: resolved ? resolvedCertainty : "syntax", from: site.id, kind: siteRelations[kind], location, provider, resolved,
      ...(relation.external === true ? { external: true } : {}),
      ...(target === undefined ? { toText: relation.target === undefined ? relation.targetText : `${relation.target.filePath}#${relation.target.qualifiedName ?? relation.target.name}` } : { to: target.id }),
    });
  }

  if (language === "typescript") {
    normaliseSourceTreeLiterals(full?.callLiterals ?? [], ownerOf, entities, relations);
  }

  if (language === "rust" && full?.rustUses !== undefined) {
    normaliseRustUses(full.rustUses, modules, entityFor, resolvedCertainty, entities, relations);
  } else for (const edge of tree.consumers) {
    const from = modules.get(edge.consumer);
    const to = modules.get(edge.target);
    if (from === undefined) continue;
    relations.push({
      attrs: { importKind: edge.kind, specifier: edge.specifier, typeOnly: edge.typeOnly },
      certainty: resolvedCertainty, from: from.id, kind: edge.kind === "re-export" ? "re-exports" : "imports",
      location: spanOf(edge.consumer, edge), provider, resolved: true, ...(to === undefined ? { toText: edge.target } : { to: to.id }),
    });
  }

  const limits: Limit[] = [];
  const limitFamilies = new Map<Limit, readonly string[]>();
  const limitScopes = new Map<Limit, LimitScope>();
  let hasExternalPackages = false;
  if (language === "typescript") {
    const externalPackages = new Map<string, Entity>();
    for (const fact of tree.externalImports ?? []) {
      const from = modules.get(fact.consumer);
      if (from === undefined) continue;
      let externalPackage = externalPackages.get(fact.packageName);
      if (externalPackage === undefined) {
        externalPackage = {
          attrs: { external: true, packageName: fact.packageName },
          certainty: "syntax", id: idOf(provider, "package", "<external>", fact.packageName, 1, 1), kind: "package",
          location: { column: 1, file: "<external>", line: 1 }, name: fact.packageName, provider, qualifiedName: fact.packageName, subkind: "external",
        };
        externalPackages.set(fact.packageName, externalPackage);
        entities.push(externalPackage);
        hasExternalPackages = true;
      }
      const location = spanOf(fact.consumer, fact);
      const site: Entity = {
        attrs: { external: true, importKind: fact.kind, packageName: fact.packageName, typeOnly: fact.typeOnly },
        certainty: "syntax", id: siteIdOf(provider, "import", fact.consumer, fact.line, fact.column, fact.endLine, fact.endColumn), kind: "site",
        location, provider, subkind: "import", text: fact.specifier,
      };
      if (fact.unresolved) {
        const limit: Limit = {
          detail: `Import '${fact.specifier}' is undeclared or could not be resolved in installed dependencies`,
          kind: "unresolved-import", location, provider, relation: "imports", typeOnly: fact.typeOnly,
        };
        limits.push(limit);
        limitScopes.set(limit, { families: ["imports"], subjects: [site.id] });
      }
      entities.push(site);
      contain(from, site);
      relations.push({
        attrs: { importKind: fact.kind, packageName: fact.packageName, specifier: fact.specifier, targetName: fact.packageName, typeOnly: fact.typeOnly },
        certainty: "syntax", external: true, from: from.id,
        kind: fact.kind === "re-export" ? "re-exports" : "imports", location, provider,
        resolved: true, site: site.id, to: externalPackage.id,
      });
    }
  }

  for (const fact of full?.inheritance ?? []) {
    const derived = entityOf(fact.derived);
    if (derived === undefined) continue;
    const base = fact.base === undefined ? undefined : entityOf(fact.base);
    relations.push({
      attrs: { heritage: fact.kind ?? "extends", targetName: fact.base?.name ?? fact.baseText },
      certainty: resolvedCertainty, from: derived.id, kind: "heritage", location: spanOf(derived.location.file, fact),
      provider, resolved: fact.resolved, ...(base === undefined ? { toText: fact.baseText } : { to: base.id }),
    });
  }

  for (const { filePath, line, specifier, targetFile, typeOnly } of tree.unresolvedImports ?? []) {
    const limit: Limit = {
      detail: targetFile === undefined ? `import '${specifier}' did not resolve` : `${targetFile} is present in the snapshot inventory but was not collected`,
      kind: targetFile === undefined ? "unresolved-import" : "uncaptured",
      location: { file: filePath, line }, provider, relation: "imports",
      ...(typeOnly === undefined ? {} : { typeOnly }), ...(targetFile === undefined ? {} : { targetFile }),
    };
    limits.push(limit);
    if (targetFile === undefined) limitFamilies.set(limit, ["imports"]);
  }

  const universe = tree.modules.map(({ filePath }) => filePath);
  for (const { detail, filePath } of tree.inputErrors ?? []) {
    const limit: Limit = {
      detail, kind: "parse-error", location: { file: filePath }, provider, relation: "imports", targetFile: filePath,
    };
    limits.push(limit);
    limitFamilies.set(limit, ["imports"]);
    limitScopes.set(limit, {
      families: ["imports"],
      paths: [...new Set([...universe, filePath, ...(hasExternalPackages ? ["<external>"] : [])])],
    });
  }

  const moduleFiles = new Set(modules.keys());
  for (const relation of full?.symbolRelations ?? []) {
    const target = relation.target;
    if (relation.external || target === undefined || moduleFiles.has(target.filePath)) continue;
    limits.push({
      detail: `${target.filePath} is a known symbol target outside the ${provider} provider universe`,
      kind: "uncaptured", location: { file: relation.evidence.filePath, line: relation.evidence.line, column: relation.evidence.column },
      provider, relation: "symbols", targetFile: target.filePath,
    });
  }
  // An ambiguous site has no single relation target. Missing declarations can
  // still limit a targets() query, even when no candidate proves a unique edge.
  for (const site of full?.typescriptEvidence?.symbolSites ?? []) {
    if (!site.candidates || site.target || !site.reason) continue;
    const { file, line, column } = site.span;
    for (const targetFile of new Set(site.candidates.map((candidate) => candidate.file))) {
      if (moduleFiles.has(targetFile) || path.isAbsolute(targetFile) || targetFile.split("/").includes("node_modules")) continue;
      limits.push({
        detail: `${targetFile} is a candidate symbol target outside the ${provider} provider universe`,
        kind: "uncaptured", location: { file, line, column }, provider, relation: "symbols", targetFile,
      });
    }
  }
  for (const { consumer, target, line, typeOnly, outOfScope } of tree.consumers) {
    if (outOfScope !== true) continue;
    limits.push({
      detail: `${target} is outside the ${provider} provider universe; facts for this import target are missing`,
      kind: "uncaptured", location: { file: consumer, line }, provider, relation: "imports", targetFile: target, typeOnly,
    });
  }

  return {
    collected: familiesOf(language, full), entities, limitFamilies, limitScopes, limits,
    provider, relations, universe,
  };
};
