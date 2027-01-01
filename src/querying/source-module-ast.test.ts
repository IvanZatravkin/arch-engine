import { requireQuerySession } from "./index";
import { describe, expect, it } from "@jest/globals";
import * as ast from "typescript7/ast";

import { withArchitectureFixture } from "../testing";
import { locationOf, qualifiedNameOf } from "./ts7-ordinary-ast";

function descendants<T extends ast.Node>(source: ast.SourceFile, matches: (node: ast.Node) => node is T): T[] {
  const results: T[] = [];
  const visit = (node: ast.Node): void => {
    if (matches(node)) results.push(node);
    node.forEachChild(visit);
  };
  source.forEachChild(visit);
  return results;
}

const propertyNames = (source: ast.SourceFile): (string | undefined)[] =>
  descendants(source, ast.isPropertySignatureDeclaration).map((node) => qualifiedNameOf(node, node.name.getText()));

describe("source locations", () => {
  it("counts LF offsets at CRLF and Unicode boundaries while keeping UTF-16 columns and end positions", () => {
    const sourceText = "const a = \"😀\"; const b = 1;\r\nconst crlf = 2;\rconst cr = 3;\u2028const lineSeparator = 4;\nconst lf = 5;";
    withArchitectureFixture({ "src/lines.ts": sourceText }, (context) => {
      const source = requireQuerySession(context).sourceFor("src/lines.ts")!;
      const statements = descendants(source, ast.isVariableStatement);
      const declarations = descendants(source, ast.isVariableDeclaration);

      expect(statements.map((statement) => locationOf(statement).line)).toEqual([1, 1, 2, 2, 2, 3]);
      expect(locationOf(statements[4]!)).toEqual({ line: 2, column: 15 });
      expect(locationOf(declarations[1]!)).toEqual({ column: 23, line: 1 });
      expect(locationOf(statements[0]!, true)).toEqual({ column: 1, endColumn: 16, endLine: 1, line: 1 });
    });
  });
});

it("keeps the paragraph separator in the ordinary column count", () => {
  withArchitectureFixture({ "src/a.ts": "const n = 1;\u2029export class Visible {}" }, (context) => {
    expect(locationOf(requireQuerySession(context).sourceFor("src/a.ts")!.statements[1]!)).toEqual({ line: 1, column: 14 });
  });
});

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
    }, (context) => {
      const source = requireQuerySession(context).sourceFor("src/m.ts")!;
      const members = descendants(source, ast.isPropertySignatureDeclaration).map((node) => ({
        line: locationOf(node).line,
        qualifiedName: qualifiedNameOf(node, node.name.getText()),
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
    }, (context) => {
      const source = requireQuerySession(context).sourceFor("src/api.ts")!;

      expect(propertyNames(source)).toEqual(["Api.a", "Api.get.id", "Api.get.a", "Api.put.id"]);
    });
  });

  it("gives members of a top-level variable's type annotation the variable's path", () => {
    withArchitectureFixture({
      "src/steps.ts": [
        "export const RV1_STEPS: readonly { bucket: string; min: number }[] = [];",
        "export const V1_STEPS: readonly { bucket: string; min: number }[] = [];",
      ].join("\n"),
    }, (context) => {
      const source = requireQuerySession(context).sourceFor("src/steps.ts")!;

      expect(propertyNames(source)).toEqual(["RV1_STEPS.bucket", "RV1_STEPS.min", "V1_STEPS.bucket", "V1_STEPS.min"]);
    });
  });

  it("names a function-valued variable's nested function by the variable once, not twice", () => {
    withArchitectureFixture({
      "src/run.ts": "export const run = () => { function inner() {} return inner; };",
    }, (context) => {
      const source = requireQuerySession(context).sourceFor("src/run.ts")!;
      const arrow = descendants(source, ast.isArrowFunction)[0]!;
      const inner = descendants(source, ast.isFunctionDeclaration)[0]!;

      expect([qualifiedNameOf(arrow, "run"), qualifiedNameOf(inner, "inner")]).toEqual(["run", "run.inner"]);
    });
  });
});
