import { describe, expect, it } from "@jest/globals";

import { withArchitectureFixture } from "../testing";

import { sourceTreeQuery } from "./index";
import type { ReviewSourceTree } from "./typescript-evidence";

const symbolSiteAt = (
  tree: ReviewSourceTree, filePath: string, line: number, column: number, kind: "heritage" | "reference",
) => tree.typescriptEvidence?.symbolSites.find(({ span, kind: siteKind }) =>
  siteKind === kind && span.file === filePath && span.line === line && span.column === column);

describe("ordinary and review corpus parity", () => {
  it("keeps a factory-returned base unresolved in both modes", () => {
    withArchitectureFixture({
      "src/factory.ts": [
        "export interface Env { ok: boolean }",
        "export type EnvCtor = new () => Env;",
        "export function createEnv(Base: EnvCtor) {",
        "  return class CustomEnv extends Base { extra = true; };",
        "}",
      ].join("\n"),
      "src/base.ts": [
        "import { createEnv, type EnvCtor } from './factory';",
        "declare const Root: EnvCtor;",
        "export default createEnv(Root);",
      ].join("\n"),
      "src/child.ts": [
        "import CustomEnv from './base';",
        "export default class ChildEnv extends CustomEnv {}",
      ].join("\n"),
    }, (context) => {
      const ordinaryContext = { ...context, includeHeritageKinds: true };
      const [ordinary] = sourceTreeQuery.collect(ordinaryContext);
      const [review] = sourceTreeQuery.collect({
        ...ordinaryContext, includeTypeImportEdges: true, includeEndPositions: true,
      });
      const childInheritance = (tree: typeof ordinary) => tree.inheritance.find(({ derived }) =>
        derived.filePath === "src/child.ts" && derived.name === "ChildEnv");
      const ordinaryFact = childInheritance(ordinary);
      const reviewFact = childInheritance(review);
      const site = symbolSiteAt(review as ReviewSourceTree, "src/child.ts", reviewFact?.line ?? -1,
        reviewFact?.column ?? -1, "heritage");

      expect(ordinaryFact).toMatchObject({ base: undefined, resolved: false });
      expect(reviewFact).toEqual(ordinaryFact);
      expect(site?.span).toMatchObject({
        file: "src/child.ts", line: reviewFact?.line, column: reviewFact?.column,
      });
      expect(reviewFact?.base).toBe(site?.target);
      expect(reviewFact?.resolved).toBe(site?.target !== undefined);
    });
  });

  it("keeps an object-map value from a CommonJS shorthand export unresolved in both modes", () => {
    const config = "const { ignores } = require('./selectors.js'); const rule = { excludeFiles: ignores }; module.exports = { rule };";
    withArchitectureFixture({
      "src/selectors.js": "const ignores = ['**/*.test.ts']; module.exports = { ignores };",
      "src/config.js": config,
    }, (context) => {
      const ordinaryContext = { ...context, includeHeritageKinds: true };
      const [ordinary] = sourceTreeQuery.collect(ordinaryContext);
      const [review] = sourceTreeQuery.collect({
        ...ordinaryContext, includeTypeImportEdges: true, includeEndPositions: true,
      });
      const ruleEntry = (tree: typeof ordinary) => tree.objectMaps.find(({ filePath, name }) =>
        filePath === "src/config.js" && name === "rule")?.entries.find(({ key }) => key === "excludeFiles");
      const ordinaryEntry = ruleEntry(ordinary);
      const reviewEntry = ruleEntry(review);
      const valueColumn = config.indexOf("excludeFiles: ignores") + "excludeFiles: ".length + 1;
      const site = symbolSiteAt(review as ReviewSourceTree, "src/config.js", 1, valueColumn, "reference");

      expect(ordinaryEntry).toMatchObject({ key: "excludeFiles", target: undefined });
      expect(reviewEntry).toMatchObject({ key: "excludeFiles", target: undefined });
      expect(reviewEntry).toEqual(ordinaryEntry);
      expect(site).toBeDefined();
      expect(site?.target).toBeUndefined();
      expect(site?.span).toMatchObject({
        file: "src/config.js", line: 1, column: valueColumn, endLine: 1,
        endColumn: valueColumn + "ignores".length,
      });
    }, { compilerOptions: { allowJs: true, checkJs: false } });
  });
});
