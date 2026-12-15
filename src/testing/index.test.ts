import { describe, expect, it } from "@jest/globals";

import { sourceTreeQuery } from "../querying";

import { withArchitectureFixture } from "./index";

describe("architecture fixtures", () => {
  it("resolves fixture node_modules through the dependency view without capturing them", () => {
    withArchitectureFixture({
      "src/use.ts": "import type { FixtureType } from '@fixture/types'; export type Used = FixtureType;",
      "node_modules/@fixture/types/package.json": JSON.stringify({ types: "index.d.ts" }),
      "node_modules/@fixture/types/index.d.ts": "export interface FixtureType {}",
    }, (context) => {
      const tree = sourceTreeQuery.collect(context)[0]!;
      expect(context.files.provenance.dependencyTypes).toBe("installed");
      expect(context.files.snapshot.files).not.toHaveProperty("node_modules/@fixture/types/index.d.ts");
      expect(tree.symbolRelations).toContainEqual(expect.objectContaining({
        external: true, target: expect.objectContaining({ name: "FixtureType" }),
      }));
    });
  });
});
