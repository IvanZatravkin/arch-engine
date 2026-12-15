import path from "node:path";

import { describe, expect, it } from "@jest/globals";
import { Node, Project, ScriptKind, ts } from "ts-morph";

import { withArchitectureFixture } from "../testing";

import { collectFactCatalog, createCodebaseModel, sourceTreeQuery } from "./index";
import { collectSymbolObservations } from "./symbol-observations";

describe("TypeScript symbol observations", () => {
  it("keeps checker-bound call, heritage, JSX, destructuring, and element sites with their written text", () => {
    const project = new Project({
      useInMemoryFileSystem: true,
      compilerOptions: { jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ESNext, allowJs: true },
    });
    const file = project.createSourceFile("/src/sample.tsx", `
      interface Shape { width: number; }
      class Base {}
      class Panel extends Base implements Shape { width = 1; }
      function render(panel: Panel) { return <Panel />; }
      function read(shape: Shape) { const { width: w } = shape; return shape["width"] + w; }
      function invoke() { return render(new Panel()); }
    `, { scriptKind: ScriptKind.TSX });
    const known = new Map<Node, { file: string; start: number; kind: "class" | "interface" | "function" | "property"; name: string; qualifiedName: string }>();
    for (const node of file.getDescendants()) {
      if (Node.isClassDeclaration(node) || Node.isInterfaceDeclaration(node) || Node.isFunctionDeclaration(node) ||
        Node.isPropertyDeclaration(node) || Node.isPropertySignature(node)) {
        const name = node.getName();
        if (name !== undefined) known.set(node, {
          file: "src/sample.tsx", start: node.getStart(),
          kind: Node.isClassDeclaration(node) ? "class" : Node.isInterfaceDeclaration(node) ? "interface" :
            Node.isFunctionDeclaration(node) ? "function" : "property",
          name, qualifiedName: name,
        });
      }
    }
    const facts = collectSymbolObservations([file], {
      rootDirectory: "/",
      declarationFor: (node) => known.get(node),
      print: (node) => node.getText(),
      fingerprint: (text) => `fp:${text}`,
      routeFor: (_operand, target) => target !== undefined && Node.isFunctionDeclaration(target) && target.getName() === "render"
        ? { specifier: "./render", implementationFile: "src/sample.tsx", via: "local" } : undefined,
    });
    const ofKind = (kind: string) => facts.filter((fact) => fact.kind === kind);

    const renderCall = ofKind("call").find(({ operand }) => operand === "render");
    expect(renderCall).toEqual(expect.objectContaining({
      target: expect.objectContaining({ name: "render" }),
      route: expect.objectContaining({ specifier: "./render" }),
      text: "render(new Panel())", fingerprint: "fp:render(new Panel())",
    }));
    expect(ofKind("construct").some(({ operand, target }) => operand === "Panel" && target?.name === "Panel")).toBe(true);
    expect(ofKind("heritage").map(({ operand, target }) => [operand, target?.name])).toEqual([
      ["Base", "Base"], ["Shape", "Shape"],
    ]);
    expect(ofKind("jsx").some(({ operand, target, text }) =>
      operand === "Panel" && target?.name === "Panel" && text === "<Panel />")).toBe(true);
    expect(ofKind("reference").some(({ operand, target }) => operand === "width" && target?.name === "width")).toBe(true);
  });

  it("retains an unresolved local occurrence without binding it by spelling", () => {
    const project = new Project({ useInMemoryFileSystem: true });
    const file = project.createSourceFile("/src/unresolved.ts", "export function run() { missingLocal(); }");
    const known = new Map<Node, { file: string; start: number; kind: "function"; name: string; qualifiedName: string }>();
    const run = file.getFunctionOrThrow("run");
    known.set(run, { file: "src/unresolved.ts", start: run.getStart(), kind: "function", name: "run", qualifiedName: "run" });
    const facts = collectSymbolObservations([file], {
      rootDirectory: "/", declarationFor: (node) => known.get(node),
      print: (node) => node.getText(), fingerprint: (text) => text,
    });

    const unresolvedCall = facts.find(({ kind, operand }) => kind === "call" && operand === "missingLocal");
    expect(unresolvedCall).toEqual(expect.objectContaining({
      kind: "call", operand: "missingLocal", owner: known.get(run), text: "missingLocal()",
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
      const file = context.project.getSourceFile(path.resolve(context.rootDirectory, "src/app.ts"));
      if (file === undefined) throw new Error("Fixture source was not loaded.");
      const known = new Map<Node, { file: string; start: number; kind: "function" | "variable"; name: string; qualifiedName: string }>();
      for (const node of file.getDescendants()) {
        if (Node.isFunctionDeclaration(node) || Node.isVariableDeclaration(node) || Node.isParameterDeclaration(node)) {
          const name = node.getName();
          if (name !== undefined) {
            known.set(node, {
              file: "src/app.ts",
              start: node.getStart(),
              kind: Node.isFunctionDeclaration(node) ? "function" : "variable",
              name,
              qualifiedName: name === "require" ? "useLocal.require" : name,
            });
          }
        }
      }
      const sites = collectSymbolObservations([file], {
        rootDirectory: context.rootDirectory,
        declarationFor: (node) => known.get(node),
        print: (node) => node.getText(),
        fingerprint: (text) => text,
      });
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
