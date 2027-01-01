import { expect, it } from "@jest/globals";
import { withArchitectureFixture } from "../testing";
import { collectSourceTree } from "./source-tree";
import { requireQuerySession } from "./ts7-session";

it("keeps unchecked JavaScript calls and literals in file order without inventing targets", () => {
  const filePath = "src/app.js";
  withArchitectureFixture({
    [filePath]: "function helper() {}\nhelper('x');",
    "src/checked.ts": "export function run() { helper('y'); } function helper(value: string) {}",
  }, (context) => {
    expect(requireQuerySession(context).sourceFor(filePath)).toBeUndefined();
    const { symbolRelations, callLiterals } = collectSourceTree({ ...context, includeEndPositions: true });
    const calls = symbolRelations!.filter(({ kind }) => kind === "call");
    expect(calls).toMatchObject([
      { source: { name: "<module>" }, evidence: { filePath, line: 2, column: 1, endLine: 2, endColumn: 12 },
        targetText: "helper", operandText: "helper" },
      { source: { name: "run" }, target: { name: "helper", filePath: "src/checked.ts" } },
    ]);
    expect(calls[0]).not.toHaveProperty("target");
    expect(callLiterals).toMatchObject([
      { filePath, callee: "helper", value: "x", argument: 0, callKind: "call",
        location: { line: 2, column: 8, endLine: 2, endColumn: 11 } },
      { callee: "helper", value: "y", argument: 0, owner: { name: "run" } },
    ]);
  }, { compilerOptions: { allowJs: false } });
});

it("emits only stable literal arguments and depth-one fields before positional spread", () => {
  withArchitectureFixture({
    "src/app.ts": [
      "declare const data: any, k: string;",
      "new Service('a', { ignored: 'old', ...data, kept: `literal`, nested: { key: 'nested' } }, ...data, 'late');",
      "send({ before: 'gone', [k]: 1, duplicate: 'old', duplicate: 'new', unsupported: k });",
      "import('./later');",
    ].join("\n"),
  }, (context) => {
    const { callLiterals } = collectSourceTree(context);
    expect(callLiterals!.map(({ callKind, callee, argument, property, value }) =>
      [callKind, callee, argument, property, value])).toEqual([
      ["construct", "Service", 0, undefined, "a"],
      ["construct", "Service", 1, "kept", "literal"],
      ["call", "send", 0, "duplicate", "new"],
    ]);
    expect(callLiterals![0].location).not.toHaveProperty("endLine");
    expect(callLiterals![0].callLocation).not.toHaveProperty("endColumn");
  });
});
