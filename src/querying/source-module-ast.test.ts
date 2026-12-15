import { describe, expect, it } from "@jest/globals";
import { SyntaxKind, type SourceFile } from "ts-morph";

import { withArchitectureFixture } from "../testing";
import { locationOf, qualifiedNameOf } from "./source-module-ast";

const propertyNames = (source: SourceFile): (string | undefined)[] =>
  source.getDescendantsOfKind(SyntaxKind.PropertySignature).map((node) => qualifiedNameOf(node, node.getName()));

describe("qualified names of nested property signatures", () => {
  it("gives nested type-literal members their owner path, distinct from the owner's own members", () => {
    withArchitectureFixture({
      "src/m.ts": [
        "export interface X {",
        "  id: string;",
        "  meta: { id: string };",
        "}",
        "export interface Review {",
        "  base: string;",
        "  unknowns: { base: string[] };",
        "}",
        "export type Options = { mode: { level: string } };",
      ].join("\n"),
    }, ({ project, rootDirectory }) => {
      const source = project.getSourceFile(`${rootDirectory}/src/m.ts`)!;
      const members = source.getDescendantsOfKind(SyntaxKind.PropertySignature).map((node) => ({
        line: locationOf(node).line,
        qualifiedName: qualifiedNameOf(node, node.getName()),
      }));

      expect(members.map(({ qualifiedName, line }) => [qualifiedName, line])).toEqual([
        ["X.id", 2],
        ["X.meta", 3],
        ["X.meta.id", 3],
        ["Review.base", 6],
        ["Review.unknowns", 7],
        ["Review.unknowns.base", 7],
        ["Options.mode", 9],
        ["Options.mode.level", 9],
      ]);
    });
  });

  it("gives members of a method signature's parameter and return types the method's path", () => {
    withArchitectureFixture({
      "src/api.ts": "export interface Api { a: number; get(opts: { id: string }): { a: string }; put(opts: { id: number }): void }",
    }, ({ project, rootDirectory }) => {
      const source = project.getSourceFile(`${rootDirectory}/src/api.ts`)!;

      expect(propertyNames(source)).toEqual(["Api.a", "Api.get.id", "Api.get.a", "Api.put.id"]);
    });
  });

  it("gives members of a top-level variable's type annotation the variable's path", () => {
    withArchitectureFixture({
      "src/steps.ts": [
        "export const RV1_STEPS: readonly { bucket: string; min: number }[] = [];",
        "export const V1_STEPS: readonly { bucket: string; min: number }[] = [];",
      ].join("\n"),
    }, ({ project, rootDirectory }) => {
      const source = project.getSourceFile(`${rootDirectory}/src/steps.ts`)!;

      expect(propertyNames(source)).toEqual(["RV1_STEPS.bucket", "RV1_STEPS.min", "V1_STEPS.bucket", "V1_STEPS.min"]);
    });
  });

  it("names a function-valued variable's nested function by the variable once, not twice", () => {
    withArchitectureFixture({
      "src/run.ts": "export const run = () => { function inner() {} return inner; };",
    }, ({ project, rootDirectory }) => {
      const source = project.getSourceFile(`${rootDirectory}/src/run.ts`)!;
      const arrow = source.getDescendantsOfKind(SyntaxKind.ArrowFunction)[0]!;
      const inner = source.getDescendantsOfKind(SyntaxKind.FunctionDeclaration)[0]!;

      expect([qualifiedNameOf(arrow, "run"), qualifiedNameOf(inner, "inner")]).toEqual(["run", "run.inner"]);
    });
  });
});
