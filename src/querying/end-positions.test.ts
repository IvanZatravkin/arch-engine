import { describe, expect, it } from "@jest/globals";

import { collectArchitectureFacts, type ArchitectureConfig } from "../core";
import { sourceTreeFactsKey, sourceTreeQuery } from "../querying";
import { withArchitectureFixture } from "../testing";

const config: ArchitectureConfig = {
  includeHeritageKinds: true, includeSymbolRelations: true,
  layers: [], moduleKind: () => "production", queries: [sourceTreeQuery], rules: [() => []],
  sourceGlobs: ["src/**/*.ts"], sourceRoots: ["src"], tsConfigFilePath: "tsconfig.json",
};

const sources = {
  "src/value.ts": "export function make(\n  seed: number,\n): number {\n  return seed;\n}\n",
  "src/use.ts": "import { make as build } from \"./value\";\nexport class Box {\n  value = build(1);\n}\n",
};

const withoutEnds = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, item) =>
  key === "endLine" || key === "endColumn" || key === "operandText" ? undefined : item));

describe("includeEndPositions", () => {
  it("adds ends and written operands, and with the flag off the facts carry none", () => {
    withArchitectureFixture(sources, ({ rootDirectory }) => {
      const off = collectArchitectureFacts(rootDirectory, config).facts.read(sourceTreeFactsKey)[0];
      const on = collectArchitectureFacts(rootDirectory, { ...config, includeEndPositions: true }).facts.read(sourceTreeFactsKey)[0];
      expect(JSON.stringify(off)).not.toMatch(/endLine|endColumn|operandText/u);
      expect(withoutEnds(on)).toEqual(JSON.parse(JSON.stringify(off)));
      const make = on.declarations.find(({ name }) => name === "make");
      expect([make?.line, make?.endLine, make?.endColumn]).toEqual([1, 5, 2]);
      const call = on.symbolRelations?.find(({ kind }) => kind === "call");
      expect([call?.operandText, call?.target?.name, call?.evidence.endLine, call?.evidence.endColumn]).toEqual(["build", "make", 3, 19]);
      expect(on.consumers[0]).toMatchObject({ column: 1, endColumn: 41, endLine: 1, line: 1 });
    });
  });
});
