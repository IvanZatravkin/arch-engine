import { describe, expect, it } from "@jest/globals";

import { openEngine, typescript } from "../../engine";
import { withArchitectureFixture } from "../../testing";

import { packageSurfaceExtension, packageSurfaceFactsKey } from ".";

describe("package surface member containment", () => {
  it("contains lexically earlier public members under their declaration and omits private members", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ name: "@demo/member-containment", exports: { ".": "./types/index.d.ts" } }),
      "src/index.ts": "export type { Zebra } from '../types/index';",
      "types/index.d.ts": "export interface Zebra { Alpha: string; }\nexport declare class Zebra { Alpha: string; Beta: string; private secret: string; }",
    }, (context) => {
      const extension = packageSurfaceExtension({ authoredRoot: "." });
      const engine = openEngine(context.files, { providers: [typescript({ extensions: [extension], tsconfig: "tsconfig.json" })], cache: false });
      const facts = engine.facts(packageSurfaceFactsKey)[0]!;
      expect(facts.declarations.map(({ name, parentKind }) => [name, parentKind]).sort()).toEqual([
        ["Alpha", "class"], ["Alpha", "interface"], ["Beta", "class"], ["Zebra", undefined], ["Zebra", undefined],
      ]);
      const surface = engine.query().packages({ kind: "npm-package", name: "@demo/member-containment" })
        .sites({ kind: "package-entry" }).targets({ kind: "exposes" }).members().all();
      expect(surface.limits.filter(({ kind }) => kind === "not-collected")).toEqual([]);
      expect(surface.items.map(({ qualifiedName }) => qualifiedName).sort()).toEqual(["Zebra.Alpha", "Zebra.Alpha", "Zebra.Beta"]);

      const declarations = engine.graph.entities("declaration").filter(({ location, qualifiedName }) =>
        location.file === "types/index.d.ts" && qualifiedName === "Zebra");
      const entities = engine.graph.entities("declaration").concat(engine.graph.entities("member"));
      const entitiesById = new Map(entities.map((entity) => [entity.id, entity]));
      expect(declarations).toHaveLength(2);
      for (const parent of declarations) {
        expect(engine.graph.relations(["exposes"]).filter(({ attrs, to }) => attrs?.exportedAs === "Zebra" && to === parent.id)).toHaveLength(1);
        const contained = engine.graph.relations(["contains"]).filter(({ from }) => from === parent.id).map(({ to }) => {
          const endpoint = to === undefined ? undefined : entitiesById.get(to);
          if (endpoint === undefined) throw new Error("Expected every contained member endpoint to resolve");
          return endpoint.qualifiedName;
        }).sort();
        expect(contained).toEqual(parent.subkind === "class" ? ["Zebra.Alpha", "Zebra.Beta"] : ["Zebra.Alpha"]);
      }
      expect(engine.graph.entities("member").some(({ name }) => name === "secret")).toBe(false);
    }, { sourceRoots: ["src"] });
  });
});
