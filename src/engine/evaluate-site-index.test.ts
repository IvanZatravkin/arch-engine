import { describe, expect, it, jest } from "@jest/globals";

import type { FactProvenance } from "../snapshot";

import { deserialiseProviderOutput, serialiseProviderOutput } from "./cache";
import { evaluate } from "./evaluate";
import { idOf, relationKey, siteIdOf, type Entity, type Relation } from "./schema";
import { Store, type ProviderOutput } from "./store";

const PROVENANCE: FactProvenance = {
  dependencyTypes: "off",
  limits: [],
  snapshot: { fingerprint: "site-index-fp", label: "site-index", root: "/repo", source: "memory" },
};

const loc = (file: string, line = 1, column = 1) => ({ column, file, line });

const moduleEntity = (file: string): Entity => ({
  certainty: "compiler",
  id: idOf("typescript", "module", file, file, 1, 1),
  kind: "module",
  location: loc(file),
  name: file,
  provider: "typescript",
  subkind: "source",
});

const declEntity = (file: string, name: string, line = 10): Entity => ({
  certainty: "compiler",
  exported: true,
  id: idOf("typescript", "declaration", file, name, line, 1),
  kind: "declaration",
  location: loc(file, line, 1),
  name,
  provider: "typescript",
  qualifiedName: name,
  subkind: "function",
});

const siteEntity = (file: string, subkind: "call" | "import", line: number, column = 1): Entity => ({
  certainty: "compiler",
  id: siteIdOf("typescript", subkind, file, line, column, line, column + 5),
  kind: "site",
  location: loc(file, line, column),
  provider: "typescript",
  subkind,
});

const containsRel = (from: string, to: string, file: string, line: number): Relation => ({
  certainty: "compiler",
  from,
  kind: "contains",
  location: loc(file, line, 1),
  provider: "typescript",
  resolved: true,
  to,
});

const makeSmallFixture = (): {
  readonly output: ProviderOutput;
  readonly callSite: Entity;
  readonly importSite: Entity;
  readonly reexportSite: Entity;
  readonly callRel: Relation;
  readonly importRel: Relation;
  readonly reexportRel: Relation;
  readonly modA: Entity;
  readonly modB: Entity;
  readonly modC: Entity;
} => {
  const modA = moduleEntity("src/a.ts");
  const modB = moduleEntity("src/b.ts");
  const modC = moduleEntity("src/c.ts");
  const targetDecl = declEntity("src/b.ts", "runTask", 3);
  const importSite = siteEntity("src/a.ts", "import", 1);
  const reexportSite = siteEntity("src/a.ts", "import", 2);
  const callSite = siteEntity("src/a.ts", "call", 5);

  const importRel: Relation = {
    attrs: { typeOnly: false },
    certainty: "compiler",
    external: false,
    from: modA.id,
    kind: "imports",
    location: loc("src/a.ts", 1, 1),
    provider: "typescript",
    resolved: true,
    site: importSite.id,
    to: modB.id,
  };
  const reexportRel: Relation = {
    attrs: { typeOnly: false },
    certainty: "compiler",
    external: false,
    from: modA.id,
    kind: "re-exports",
    location: loc("src/a.ts", 2, 1),
    provider: "typescript",
    resolved: true,
    site: reexportSite.id,
    to: modC.id,
  };
  const callRel: Relation = {
    attrs: { targetFile: "src/b.ts", targetName: "runTask" },
    certainty: "compiler",
    from: callSite.id,
    kind: "calls",
    location: loc("src/a.ts", 5, 1),
    provider: "typescript",
    resolved: true,
    site: callSite.id,
    to: targetDecl.id,
  };

  const output: ProviderOutput = {
    collected: new Set(["module", "declaration", "site:call", "site:import", "relation:calls", "imports"]),
    entities: [modA, modB, modC, targetDecl, importSite, reexportSite, callSite],
    limits: [],
    provider: "typescript",
    relations: [
      containsRel(modA.id, importSite.id, "src/a.ts", 1),
      containsRel(modA.id, reexportSite.id, "src/a.ts", 2),
      containsRel(modA.id, callSite.id, "src/a.ts", 5),
      containsRel(modB.id, targetDecl.id, "src/b.ts", 3),
      importRel,
      reexportRel,
      callRel,
    ],
    universe: ["src/a.ts", "src/b.ts", "src/c.ts"],
  };

  return { callRel, callSite, importRel, importSite, modA, modB, modC, output, reexportRel, reexportSite };
};

describe("evaluate site index", () => {
  it("resolves call targets, import site targets, import site imports, and call site module imports", () => {
    const fixture = makeSmallFixture();
    const rehydrated = deserialiseProviderOutput(JSON.parse(JSON.stringify(serialiseProviderOutput(fixture.output))));

    for (const store of [new Store([fixture.output], PROVENANCE), new Store([rehydrated], PROVENANCE)]) {
      const callTargetResult = evaluate(store, [["sites", { kind: "call", target: { file: "src/b.ts", name: "runTask" } }]]);
      expect(callTargetResult.items.map(({ id }) => id)).toEqual([fixture.callSite.id]);
      expect(callTargetResult.touched.relations.map(relationKey)).toEqual([relationKey(fixture.callRel)]);

      const targetsResult = evaluate(store, [["sites", { kind: "import" }], ["targets"]]);
      expect(targetsResult.items.map(({ id }) => id)).toEqual([fixture.modB.id, fixture.modC.id]);
      expect(targetsResult.touched.relations.map(relationKey)).toEqual([
        relationKey(fixture.importRel),
        relationKey(fixture.reexportRel),
      ]);

      const importsResult = evaluate(store, [["sites", { kind: "import" }], ["imports"]]);
      expect(importsResult.items.map(({ id }) => id)).toEqual([fixture.modB.id, fixture.modC.id]);
      expect(importsResult.touched.relations.map(relationKey)).toEqual([
        relationKey(fixture.importRel),
        relationKey(fixture.reexportRel),
      ]);

      const callImportsResult = evaluate(store, [["sites", { kind: "call" }], ["imports"]]);
      expect(callImportsResult.items.map(({ id }) => id)).toEqual([fixture.modB.id, fixture.modC.id]);
      expect(callImportsResult.touched.relations.map(relationKey)).toEqual([
        relationKey(fixture.importRel),
        relationKey(fixture.reexportRel),
      ]);
    }
  });

  it("evaluates sites({kind:'call',target}), targets(), and imports() on 5000+ relations without calling store.relations", () => {
    const entities: Entity[] = [];
    const relations: Relation[] = [];
    const universe: string[] = [];

    const specialMod = moduleEntity("src/special.ts");
    const specialDecl = declEntity("src/special.ts", "specialTarget", 4);
    entities.push(specialMod, specialDecl);
    relations.push(containsRel(specialMod.id, specialDecl.id, "src/special.ts", 4));
    universe.push("src/special.ts");

    const moduleCount = 200;
    const mods: Entity[] = [];
    const decls: Entity[] = [];
    for (let index = 0; index < moduleCount; index += 1) {
      const file = `src/m${index}.ts`;
      const mod = moduleEntity(file);
      const decl = declEntity(file, `fn${index}`, 10);
      mods.push(mod);
      decls.push(decl);
      entities.push(mod, decl);
      relations.push(containsRel(mod.id, decl.id, file, 10));
      universe.push(file);
    }

    let expectedCallSite: Entity | undefined;
    let expectedCallRel: Relation | undefined;
    const expectedImportTargets: Entity[] = [];
    const expectedImportRels: Relation[] = [];

    for (let index = 0; index < moduleCount; index += 1) {
      const file = `src/m${index}.ts`;
      const mod = mods[index]!;
      for (let callIndex = 0; callIndex < 15; callIndex += 1) {
        const line = 20 + callIndex;
        const site = siteEntity(file, "call", line);
        const isSpecial = index === 7 && callIndex === 3;
        const target = isSpecial ? specialDecl : decls[(index + callIndex + 1) % moduleCount]!;
        const targetFile = isSpecial ? "src/special.ts" : `src/m${(index + callIndex + 1) % moduleCount}.ts`;
        const targetName = isSpecial ? "specialTarget" : `fn${(index + callIndex + 1) % moduleCount}`;
        const relation: Relation = {
          attrs: { targetFile, targetName },
          certainty: "compiler",
          from: site.id,
          kind: "calls",
          location: loc(file, line, 1),
          provider: "typescript",
          resolved: true,
          site: site.id,
          to: target.id,
        };
        entities.push(site);
        relations.push(containsRel(mod.id, site.id, file, line), relation);
        if (isSpecial) {
          expectedCallSite = site;
          expectedCallRel = relation;
        }
      }

      for (let importIndex = 0; importIndex < 10; importIndex += 1) {
        const line = 1 + importIndex;
        const site = siteEntity(file, "import", line);
        const targetMod = mods[(index + importIndex + 1) % moduleCount]!;
        const relation: Relation = {
          attrs: { typeOnly: false },
          certainty: "compiler",
          external: false,
          from: mod.id,
          kind: importIndex === 9 ? "re-exports" : "imports",
          location: loc(file, line, 1),
          provider: "typescript",
          resolved: true,
          site: site.id,
          to: targetMod.id,
        };
        entities.push(site);
        relations.push(containsRel(mod.id, site.id, file, line), relation);
        if (index === 0) {
          expectedImportTargets.push(targetMod);
          expectedImportRels.push(relation);
        }
      }
    }

    expect(relations.length).toBeGreaterThan(5000);
    const store = new Store([{
      collected: new Set(["module", "declaration", "site:call", "site:import", "relation:calls", "imports"]),
      entities,
      limits: [],
      provider: "typescript",
      relations,
      universe,
    }], PROVENANCE);

    const expectedTargetIds = [...expectedImportTargets]
      .sort((left, right) => left.location.file.localeCompare(right.location.file))
      .map(({ id }) => id);
    const expectedImportKeys = expectedImportRels.map(relationKey);

    const relationsSpy = jest.spyOn(Store.prototype, "relations");
    try {
      const callResult = evaluate(store, [["sites", { kind: "call", target: { file: "src/special.ts", name: "specialTarget" } }]]);
      expect(callResult.items).toEqual([expectedCallSite]);
      expect(callResult.touched.relations).toEqual([expectedCallRel]);

      const targetsResult = evaluate(store, [["files", "src/m0.ts"], ["sites", { kind: "import" }], ["targets"]]);
      expect(targetsResult.items.map(({ id }) => id)).toEqual(expectedTargetIds);
      expect(targetsResult.touched.relations.map(relationKey)).toEqual(expectedImportKeys);

      const importsResult = evaluate(store, [["files", "src/m0.ts"], ["sites", { kind: "import" }], ["imports"]]);
      expect(importsResult.items.map(({ id }) => id)).toEqual(expectedTargetIds);
      expect(importsResult.touched.relations.map(relationKey)).toEqual(expectedImportKeys);

      expect(relationsSpy).not.toHaveBeenCalled();
    } finally {
      relationsSpy.mockRestore();
    }
  });
});
