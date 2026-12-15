import { describe, expect, it } from "@jest/globals";

import { normalisePackageSurface } from "./normalise";
import type { PackageSurfaceFacts } from "./types";

describe("package surface normalisation", () => {
  it("marks exposed external declarations and omits their support modules", () => {
    const fact: PackageSurfaceFacts = {
      declarations: [{
        aliases: [{ column: 1, endColumn: 9, endLine: 1, filePath: "src/index.d.ts", line: 1,
          module: "src/index.d.ts", name: "External", subpath: "." }],
        column: 1, documented: false, endColumn: 9, endLine: 1, external: true,
        exportedAs: [{ name: "External", subpath: "." }], filePath: "node_modules/external-types/index.d.ts",
        kind: "interface", line: 1, locations: [], moduleKind: undefined, name: "External",
        qualifiedName: "External", static: false,
      }],
      entries: [{ arrayOrdinals: [], column: 20, conditionPath: [], endColumn: 34, endLine: 1,
        field: "exports", line: 1, module: "src/index.d.ts", state: "resolved", subpath: ".", target: "./index.d.ts" }],
      manifest: "package.json", packageName: "@demo/pkg", state: "valid",
    };
    const output = normalisePackageSurface(fact, {
      collected: new Set(), entities: [], limits: [], provider: "typescript", relations: [], universe: [],
    });
    const exposed = output.relations.find(({ kind }) => kind === "exposes");
    expect(exposed?.external).toBe(true);
    expect(output.entities.filter(({ kind }) => kind === "module").map(({ location }) => location.file)).toEqual(["src/index.d.ts"]);
    expect(output.relations.filter(({ kind }) => kind === "contains").map(({ to }) => to)).not.toContain(exposed?.to);
  });
});
