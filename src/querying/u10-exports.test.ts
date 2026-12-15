import { describe, expect, it } from "@jest/globals";
import { Node as MorphNode } from "ts-morph";

import { withArchitectureFixture } from "../testing";

import { collectExportEvidence, collectModuleExportEvidence } from "./export-evidence";
import { collectFactCatalog, createCodebaseModel, sourceTreeQuery } from "./index";

describe("review export evidence", () => {
  const files = {
    "src/impl.ts": "const local = 1; export const value = 1; export interface Shape {} export { local as localAlias, type local as LocalType };",
    "src/first.ts": "export { value as firstValue, type Shape as FirstShape } from \"./impl\";",
    "src/index.ts": [
      "export { firstValue as publicValue, FirstShape as PublicShape } from \"./first\";",
      "export type * as TypeNamespace from \"./impl\";",
      "export * as ValueNamespace from \"./impl\";",
    ].join("\n"),
  };

  it("keeps local aliases, barrel identity and type-only exports aligned with resolved re-export routes", () => {
    withArchitectureFixture(files, (context) => {
      const model = createCodebaseModel(collectFactCatalog(context, [sourceTreeQuery]));
      const indexExports = model.exports.toArray().filter(({ sourceFile }) => sourceFile === "src/index.ts");
      const implExports = model.exports.toArray().filter(({ sourceFile }) => sourceFile === "src/impl.ts");

      expect(indexExports).toEqual(expect.arrayContaining([
        expect.objectContaining({
          exportedName: "publicValue", kind: "re-export", sourceFile: "src/index.ts", typeOnly: false,
          target: expect.objectContaining({ filePath: "src/impl.ts", name: "value" }),
        }),
        expect.objectContaining({
          exportedName: "PublicShape", kind: "re-export", sourceFile: "src/index.ts", typeOnly: true,
          target: expect.objectContaining({ filePath: "src/impl.ts", name: "Shape" }),
        }),
        expect.objectContaining({ exportedName: "TypeNamespace", sourceFile: "src/index.ts", typeOnly: true }),
        expect.objectContaining({ exportedName: "ValueNamespace", sourceFile: "src/index.ts", typeOnly: false }),
      ]));
      expect(implExports).toEqual(expect.arrayContaining([
        expect.objectContaining({
          exportedName: "localAlias", kind: "local", sourceFile: "src/impl.ts", typeOnly: false,
          target: expect.objectContaining({ filePath: "src/impl.ts", name: "local" }),
        }),
        expect.objectContaining({
          exportedName: "LocalType", kind: "local", sourceFile: "src/impl.ts", typeOnly: true,
          target: expect.objectContaining({ filePath: "src/impl.ts", name: "local" }),
        }),
      ]));
      expect(model.moduleEdges.toArray()).toEqual(expect.arrayContaining([
        expect.objectContaining({ consumer: "src/index.ts", kind: "re-export", target: "src/first.ts" }),
        expect.objectContaining({ consumer: "src/first.ts", kind: "re-export", target: "src/impl.ts" }),
      ]));
    });
  });

  it("retains unavailable export signatures as null with evidence and omits unresolved targets cleanly", () => {
    withArchitectureFixture(files, (context) => {
      const source = context.project.getSourceFiles()
        .find((sourceFile) => sourceFile.getFilePath().endsWith("/src/index.ts"));
      if (source === undefined) throw new Error("Fixture source was not loaded.");

      const resolver = (node: unknown) => {
        if (!MorphNode.isNode(node)) return undefined;
        if (!MorphNode.isVariableDeclaration(node) && !MorphNode.isInterfaceDeclaration(node)) return undefined;
        const name = node.getName();
        return {
          file: "src/impl.ts", start: node.getStart(),
          kind: MorphNode.isInterfaceDeclaration(node) ? "interface" as const : "variable" as const,
          name, qualifiedName: name,
        };
      };
      const unavailable = () => ({
        signature: null,
        signatureEvidence: {
          location: { file: "src/impl.ts", line: 1, column: 1, endLine: 1, endColumn: 2, start: 0, end: 1 },
          basis: "declared" as const, status: "unavailable" as const, detail: "renderer unavailable",
        },
      });

      const evidence = collectModuleExportEvidence(source, resolver, unavailable);
      expect(collectExportEvidence(source, resolver, unavailable)).toEqual(evidence);
      expect(evidence).toEqual(expect.arrayContaining([
        expect.objectContaining({
          name: "publicValue", signature: null, typeOnly: false,
          signatureEvidence: expect.objectContaining({ status: "unavailable" }),
          target: expect.objectContaining({ name: "value" }),
        }),
        expect.objectContaining({
          name: "PublicShape", signature: null, typeOnly: true,
          signatureEvidence: expect.objectContaining({ status: "unavailable" }),
          target: expect.objectContaining({ name: "Shape" }),
        }),
      ]));

      const unresolved = collectExportEvidence(source, () => undefined, unavailable);
      const unresolvedValue = unresolved.find(({ name }) => name === "publicValue");
      const unresolvedTypeNs = unresolved.find(({ name }) => name === "TypeNamespace");
      expect(unresolvedValue).toEqual(expect.objectContaining({ name: "publicValue", signature: null, typeOnly: false }));
      expect(unresolvedValue?.target).toBeUndefined();
      expect(unresolvedTypeNs).toEqual(expect.objectContaining({ name: "TypeNamespace", signature: null, typeOnly: true }));
    });
  });
});
