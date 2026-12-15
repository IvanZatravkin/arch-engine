import { describe, expect, it } from "@jest/globals";

import { withArchitectureFixture } from "../testing";

import {
  collectFactCatalog,
  createCodebaseModel,
  sourceTreeQuery,
  type CodebaseModel,
  type QueryContext,
} from "./index";

const modelFor = (files: Readonly<Record<string, string>>): CodebaseModel =>
  withArchitectureFixture(files, (context: QueryContext) =>
    createCodebaseModel(collectFactCatalog(context, [sourceTreeQuery])),
  );

describe("generic runtime query semantics", () => {
  it("retains object observations for selected JavaScript outside the compiler program", () => {
    const model = modelFor({
      "src/options.js": "const read = () => ({ value: 1 }); export const options = { input: { main: 'entry.ts' }, plugins: [() => true], count: 3, nested: read().value };",
    });
    expect(model.objectMaps.toArray()).toEqual([
      expect.objectContaining({ filePath: "src/options.js", name: "options", entries: [
        expect.objectContaining({ key: "input", target: undefined }),
        expect.objectContaining({ key: "plugins", target: undefined }),
        expect.objectContaining({ key: "count", value: 3 }),
        expect.objectContaining({ key: "nested", target: undefined }),
      ] }),
    ]);
  });

  it("retains runtime edges for mixed value and type imports", () => {
    const model = modelFor({
      "src/consumer.ts": "import Runtime, { type Shape } from \"./value\"; export const result = Runtime;",
      "src/value.ts": "export default true; export interface Shape {}",
    });

    expect(model.moduleEdges.runtime().from("src/consumer.ts").toArray()).toEqual([
      expect.objectContaining({ kind: "import", target: "src/value.ts", typeOnly: false }),
    ]);
  });

  it("keeps explicit value re-exports runtime beside type-only export stars", () => {
    const model = modelFor({
      "src/barrel.ts": "export type * from \"./values\"; export { Value } from \"./values\";",
      "src/values.ts": "export enum Value { One }",
    });

    expect(model.moduleEdges.from("src/barrel.ts").toArray().map(({ typeOnly }) => typeOnly)).toEqual([true, false]);
    expect(model.moduleEdges.runtime().from("src/barrel.ts").toArray()).toEqual([
      expect.objectContaining({ kind: "re-export", target: "src/values.ts", typeOnly: false }),
    ]);
    expect(model.exports.filter(({ exportedName, sourceFile, typeOnly }) =>
      sourceFile === "src/barrel.ts" && exportedName === "Value" && !typeOnly,
    ).toArray()).toEqual([
      expect.objectContaining({
        kind: "re-export",
        target: { filePath: "src/values.ts", kind: "enum", name: "Value" },
        typeOnly: false,
      }),
    ]);
  });
});
