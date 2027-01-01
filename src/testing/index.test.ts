import { describe, expect, it } from "@jest/globals";

import { sourceTreeQuery } from "../querying";

import { withArchitectureFixture } from "./index";

describe("architecture fixtures", () => {
  it("keeps non-code files in the snapshot but outside typed inputs and the checked tree", () => {
    withArchitectureFixture({
      "src/value.ts": "export const value = 1;",
      "src/notes.md": "captured",
      "src/data.json": "{}",
    }, (context) => {
      expect(context.files.text("src/notes.md")).toBe("captured");
      expect(context.files.text("src/data.json")).toBe("{}");
      expect(context.sourceModules.map(({ filePath }) => filePath)).toEqual(["src/value.ts"]);
      expect(context.session!.sourceFor("src/data.json")).toBeUndefined();
      expect(sourceTreeQuery.collect(context)[0]!.modules.map(({ filePath }) => filePath)).toEqual(["src/value.ts"]);
    });
  });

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
