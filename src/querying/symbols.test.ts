/** Purpose: Check selector origins without confusing aliases, cycles and declaration identities. */
import { expect, it } from "@jest/globals";
import type { Node } from "typescript7/ast";
import { withArchitectureFixture } from "../testing";
import { requireQuerySession } from "./ts7-session";
import { comesFromPackageExport, declarationsOf, identitiesOf, primeSymbols } from "./ts7-symbols";

it("follows initializer bindings and subpath imports without choosing unrelated or cyclic targets", () => {
  withArchitectureFixture({
    "src/index.ts": [
      "import { factory as make } from 'pkg/internal';",
      "import * as ns from 'pkg';",
      "import { factory } from 'pkg-other';",
      "const alias = make, cycleA = cycleB, cycleB = cycleA;",
      "alias(); ns.factory(); factory(); cycleA();",
      "function local(make: () => void) { make(); }",
    ].join("\n"),
  }, (context) => {
    const session = requireQuerySession(context);
    const source = session.sourceFor("src/index.ts")!;
    const calls: Node[] = [];
    const visit = (node: Node): void => {
      if (session.ast.isCallExpression(node)) calls.push(node.expression);
      node.forEachChild(visit);
    };
    visit(source);
    primeSymbols(session, calls);
    const selector = { packageName: "pkg", exportName: "factory" };
    expect(calls.map((node) => comesFromPackageExport(session, node, selector)))
      .toEqual([true, true, false, false, false]);
    expect(identitiesOf(session, calls[0], context.rootDirectory)).toEqual([{ file: "src/index.ts", symbol: "alias" }]);
    expect(identitiesOf(session, calls[1], context.rootDirectory)).toEqual([]);
  });
});

it("retains import provenance without projecting a singleton identity from a partial binding", () => {
  withArchitectureFixture({
    "src/widget.ts": "export function Widget() { return null; }",
    "src/index.tsx": "import { Widget as View } from '@/widget'; const page = <View/>;",
  }, (context) => {
    const session = requireQuerySession(context);
    const statement = session.sourceFor("src/index.tsx")!.statements[1];
    if (!session.ast.isVariableStatement(statement)) throw new Error("Expected page variable");
    const view = statement.declarationList.declarations[0].initializer!;
    if (!session.ast.isJsxSelfClosingElement(view)) throw new Error("Expected JSX tag");
    const [binding] = session.symbols([view.tagName]);
    const [target] = session.aliases([binding!]);
    expect(target!.declarations).toHaveLength(1);
    const missing = { sourceFileId: "unavailable", index: 0, resolve: { *gen() { return undefined; } } };
    Object.defineProperty(target!, "declarations", { value: [...target!.declarations, missing] });
    primeSymbols(session, [view.tagName]);
    expect(session.symbolDeclarations([target!])[0].map(Boolean)).toEqual([true, false]);
    expect(comesFromPackageExport(session, view.tagName, { packageName: "@/widget", exportName: "Widget" })).toBe(true);
    expect(declarationsOf(session, view.tagName)).toEqual([]);
    expect(identitiesOf(session, view.tagName, context.rootDirectory)).toEqual([]);
  });
});
