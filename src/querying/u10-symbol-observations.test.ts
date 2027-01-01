import { describe, expect, it } from "@jest/globals";
import * as ast from "typescript7/ast";

import { withArchitectureFixture } from "../testing";
import { collectFactCatalog, createCodebaseModel, sourceTreeQuery, type QueryContext } from "./index";
import { collectIndex } from "./ts7-evidence/declarations";
import { projectModules } from "./ts7-evidence/modules";
import { collectRelations } from "./ts7-evidence/relations";
import { querySites } from "./ts7-evidence/semantics";
import { planSites } from "./ts7-evidence/sites";
import { requireQuerySession } from "./ts7-session";

// Use the projection before module-site suppression to observe both kinds of require.
function observe(context: QueryContext) {
  const session = requireQuerySession(context);
  const index = collectIndex(session, context.sourceModules.map(({ filePath }) => filePath));
  const sites = planSites(index.nodes);
  const answers = querySites(session, index, sites);
  const modules = projectModules(session, context, index);
  const parameters = new Map<unknown, ReturnType<typeof index.declarationAt>>();
  for (const node of index.nodes) {
    if (!ast.isParameterDeclaration(node) || node.name?.getText() !== "require") continue;
    const { file, start } = session.positionOf(node);
    parameters.set(node, { file, start, name: "require", kind: "variable", qualifiedName: "useLocal.require" });
  }
  const declarationAt = (node: unknown) => index.declarationAt(node) ?? parameters.get(node);
  return collectRelations(session, { ...index, declarationAt }, sites, answers, modules,
    (node) => `fp:${node.getText()}`, context).symbolSites;
}

describe("TypeScript symbol observations", () => {
  it("keeps checker-bound call, heritage, JSX, destructuring, and element sites with their written text", () => {
    const facts = withArchitectureFixture({
      "src/sample.tsx": `
        interface Shape { width: number; }
        class Base {}
        export class Panel extends Base implements Shape { width = 1; }
        export function render(panel: Panel) { return <Panel />; }
        function read(shape: Shape) { const { width: w } = shape; return shape["width"] + w; }
      `,
      "src/render.ts": "export { Panel, render } from './sample';",
      "src/caller.ts": "import { Panel, render } from './render'; function invoke() { return render(new Panel()); }",
    }, observe);
    const ofKind = (kind: string) => facts.filter((fact) => fact.kind === kind);

    const renderCall = ofKind("call").find(({ operand }) => operand === "render");
    expect(renderCall).toEqual(expect.objectContaining({
      target: expect.objectContaining({ name: "render" }),
      route: { specifier: "./render", entryFile: "src/render.ts", via: "reexport", implementationFile: "src/sample.tsx" },
      text: "render(new Panel())", fingerprint: "fp:render(new Panel())",
    }));
    expect(ofKind("construct").some(({ operand, target }) => operand === "Panel" && target?.name === "Panel")).toBe(true);
    expect(ofKind("heritage").map(({ operand, target }) => [operand, target?.name])).toEqual([
      ["Base", "Base"], ["Shape", "Shape"],
    ]);
    expect(ofKind("jsx").some(({ operand, target, text }) =>
      operand === "Panel" && target?.name === "Panel" && text === "<Panel />")).toBe(true);
    expect(ofKind("reference").some(({ operand, target }) => operand === "width" && target?.name === "width")).toBe(true);
    expect(ofKind("reference").filter(({ target }) => target?.name === "width").map(({ text }) => text))
      .toEqual(["width: w", "shape[\"width\"]"]);
  });

  it("retains an unresolved local occurrence without binding it by spelling", () => {
    const facts = withArchitectureFixture({
      "src/unresolved.ts": "export function run() { missingLocal(); }",
    }, observe);
    const unresolvedCall = facts.find(({ kind, operand }) => kind === "call" && operand === "missingLocal");
    expect(unresolvedCall).toEqual(expect.objectContaining({
      kind: "call", operand: "missingLocal", text: "missingLocal()",
      owner: { file: "src/unresolved.ts", start: 0, kind: "function", name: "run", qualifiedName: "run" },
    }));
    expect(unresolvedCall).not.toHaveProperty("target");
  });

  it("marks locally shadowed require('./dep') calls without creating a module edge while keeping unshadowed require('./dep') as CommonJS", () => {
    withArchitectureFixture({
      "src/dep.ts": "export const x = 1;",
      "src/app.ts": [
        "export function useLocal(require: (id: string) => number) { return require(\"./dep\"); }",
        "export const real = require(\"./dep\");",
      ].join("\n"),
    }, (context) => {
      const sites = observe(context);
      const requireCalls = sites.filter(({ kind, operand }) => kind === "call" && operand === "require");
      const shadowedCall = requireCalls.find(({ owner }) => owner?.name === "useLocal");
      const unshadowedCall = requireCalls.find(({ owner }) => owner?.name === "real");

      expect(shadowedCall).toEqual(expect.objectContaining({
        kind: "call",
        operand: "require",
        requireIsShadowed: true,
        target: expect.objectContaining({ name: "require", qualifiedName: "useLocal.require" }),
        text: "require(\"./dep\")",
      }));
      expect(unshadowedCall).toBeDefined();
      expect(unshadowedCall).not.toHaveProperty("requireIsShadowed");

      const model = createCodebaseModel(collectFactCatalog(context, [sourceTreeQuery]));
      expect(model.moduleEdges.toArray()).toEqual([
        expect.objectContaining({ consumer: "src/app.ts", kind: "require", specifier: "./dep", target: "src/dep.ts" }),
      ]);
    });
  });
});
