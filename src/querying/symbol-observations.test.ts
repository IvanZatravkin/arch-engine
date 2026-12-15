import { describe, expect, it } from "@jest/globals";
import { Node, Project } from "ts-morph";

import { collectSymbolObservations } from "./symbol-observations";

describe("symbol observations for uninstalled packages", () => {
  it("attributes a use of an import whose package is not installed to that package, and nothing in a function without one", () => {
    const project = new Project({ useInMemoryFileSystem: true });
    const file = project.createSourceFile("/src/uses.ts", [
      "import { z } from \"zod\";",
      "export function use() { return z.string(); }",
      "export function plain() { return 1; }",
    ].join("\n"));
    const known = new Map<Node, { file: string; start: number; kind: "function"; name: string; qualifiedName: string }>();
    for (const name of ["use", "plain"]) {
      const declaration = file.getFunctionOrThrow(name);
      known.set(declaration, { file: "src/uses.ts", start: declaration.getStart(), kind: "function", name, qualifiedName: name });
    }
    const facts = collectSymbolObservations([file], {
      rootDirectory: "/", declarationFor: (node) => known.get(node),
      print: (node) => node.getText(), fingerprint: (text) => text,
    });

    const packaged = facts.filter(({ externalPackage }) => externalPackage !== undefined);
    expect(packaged).toEqual([expect.objectContaining({
      owner: known.get(file.getFunctionOrThrow("use")), externalPackage: "zod",
    })]);
    expect(facts.filter(({ owner }) => owner === known.get(file.getFunctionOrThrow("plain")))).toEqual([]);
  });
});
