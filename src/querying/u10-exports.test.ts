import { describe, expect, it } from "@jest/globals";

import { withArchitectureFixture } from "../testing";

import { collectFactCatalog, createCodebaseModel, requireQuerySession, sourceTreeQuery } from "./index";
import { contentIndex } from "./ts7-evidence/content";
import { unavailable } from "./ts7-evidence/declared";
import { collectIndex } from "./ts7-evidence/declarations";
import { collectDeclarations } from "./ts7-evidence/exports";
import { querySites } from "./ts7-evidence/semantics";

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
      const session = requireQuerySession(context);
      const index = collectIndex(session, Object.keys(files));
      const answers = querySites(session, index, []);
      const read = (declarationAt = index.declarationAt) => collectDeclarations(
        session, { ...index, declarationAt }, answers, new Set(), contentIndex(index),
        (active, nodes) => new Map(nodes.map((node) => [node, unavailable(node, active, "renderer unavailable")])),
      ).modules.find(({ file }) => file === "src/index.ts")!.exports;
      const evidence = read();
      expect(evidence).toEqual(expect.arrayContaining([
        expect.objectContaining({
          name: "publicValue", signature: null, typeOnly: false,
          signatureEvidence: expect.objectContaining({ status: "unavailable", detail: "renderer unavailable" }),
          target: expect.objectContaining({ name: "value" }),
        }),
        expect.objectContaining({
          name: "PublicShape", signature: null, typeOnly: true,
          signatureEvidence: expect.objectContaining({ status: "unavailable", detail: "renderer unavailable" }),
          target: expect.objectContaining({ name: "Shape" }),
        }),
      ]));

      const unresolved = read(() => undefined);
      const unresolvedValue = unresolved.find(({ name }) => name === "publicValue");
      const unresolvedTypeNs = unresolved.find(({ name }) => name === "TypeNamespace");
      expect(unresolvedValue).toEqual(expect.objectContaining({ name: "publicValue", signature: null, typeOnly: false }));
      expect(unresolvedValue?.target).toBeUndefined();
      expect(unresolvedTypeNs).toEqual(expect.objectContaining({ name: "TypeNamespace", signature: null, typeOnly: true }));
    });
  });

  it("retains the name without proving a target from only part of an overload set", () => {
    withArchitectureFixture({ "src/a.ts": "export function run() {}" }, (context) => {
      const session = requireQuerySession(context);
      const index = collectIndex(session, ["src/a.ts"]);
      const [symbol] = session.exportsOfModules([session.moduleSymbols(index.sources)[0]!])[0];
      const missing = { sourceFileId: "unknown", index: 0, resolve: { *gen() { return undefined; } } };
      Object.defineProperty(symbol, "declarations", { value: [...symbol.declarations, missing] });
      const answers = querySites(session, index, []);
      const [module] = collectDeclarations(session, index, answers, new Set(), contentIndex(index)).modules;
      expect(module.exports).toEqual([expect.objectContaining({
        name: "run", signature: null, signatureEvidence: expect.objectContaining({ status: "unavailable" }),
      })]);
      expect(module.exports[0].target).toBeUndefined();
    });
  });

  it("separates CommonJS names from shadowed writes and preserves TSX overload occurrences", () => {
    const inputs = {
      "src/service.cjs": "const open = () => 1; module.exports = { open, close: () => 2 };",
      "src/detached.cjs": "exports = {}; exports.stale = 1; module.exports.current = 1;",
      "src/add.js": "exports.add = function(a, b) { return a + b; };",
      "src/hidden.cjs": "function fake(exports, module) { exports.hidden = 1; module.exports = { nope: 1 }; }",
      "src/field.js": "class View { field = 1; } module.exports = { View };",
      "src/view.tsx": [
        "export function View(value: string): JSX.Element;",
        "export function View(value: string) { return <span>{value}</span>; }",
        "View.title = 'Visible';",
      ].join("\n"),
    };
    withArchitectureFixture(inputs, (context) => {
      const session = requireQuerySession(context);
      const index = collectIndex(session, Object.keys(inputs));
      const answers = querySites(session, index, []);
      const { modules } = collectDeclarations(session, index, answers, new Set(), contentIndex(index));
      const rows = (path: string) => modules.find(({ file }) => file === path)!.exports;
      for (const [path, names] of [
        ["src/service.cjs", ["open", "close"]], ["src/add.js", ["add"]], ["src/field.js", ["View"]],
      ] as const) {
        for (const name of names) {
          const entries = rows(path).filter((entry) => entry.name === name);
          expect(entries).toHaveLength(1);
          const [entry] = entries;
          expect(entry.signature).not.toEqual(name);
          if (entry.signature === null) {
            expect(entry.signatureEvidence).toMatchObject({ status: "unavailable", detail: expect.any(String) });
          }
        }
      }
      expect(rows("src/detached.cjs").map(({ name }) => name)).toContain("current");
      expect(rows("src/detached.cjs").some(({ name }) => name === "stale")).toBe(false);
      expect(rows("src/hidden.cjs")).toEqual([]);
      expect(rows("src/field.js").some(({ name }) => name === "field")).toBe(false);
      const functions = rows("src/view.tsx").filter(({ name, target }) => name === "View" && target?.kind === "function");
      expect(functions.map(({ target }) => target!.start)).toEqual([0, inputs["src/view.tsx"].indexOf("\n") + 1]);
    }, { compilerOptions: { allowJs: true } });
  });
});
