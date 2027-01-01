import { expect, it } from "@jest/globals";
import { openEngine, typescript } from "../../engine/open";
import { snapshotFromFiles } from "../../snapshot";
import { sourceTreeFactsKey, type ReviewSourceTree } from "../index";

it("keeps handlers from each flattened dictionary only for checked library operations", () => {
  const source = [
    "import { group } from './group';",
    "const local = { actions: { second: (x: number) => x + 1, ['third']: (x: number) => x + 2 } };",
    "const groups = [group, local];",
    "const pairs = groups.flatMap(item => Object.entries(item.actions));",
    "type Registry = Record<string, (x: number) => number>;",
    "const registry: Registry = Object.fromEntries(pairs);",
    "const custom = { fromEntries(_pairs: unknown): Registry { return {}; } };",
    "const other = custom.fromEntries(pairs);",
    "declare const key: 'first' | 'second';",
    "registry[key](1); other[key](1);",
  ].join("\n");
  const snapshot = snapshotFromFiles({
    "src/group.ts": [
      "function named(x: number) { return x; }",
      "const code = 'first';",
      "export const group = { actions: { [code]: named } };",
    ].join("\n"),
    "src/main.ts": source,
  });
  const engine = openEngine(snapshot, { providers: [typescript({ mode: "review" })] });
  const tree: ReviewSourceTree = engine.facts(sourceTreeFactsKey)[0]!;
  const calls = tree.typescriptEvidence!.symbolSites.filter(({ kind }) => kind === "call");
  const dispatch = calls.find(({ operand }) => operand === "registry[key]")!;
  expect(dispatch.target).toBeUndefined();
  expect(dispatch.reason).toMatch(/computed key/u);
  expect(dispatch.selectedSignature).toBeDefined();
  expect(dispatch.candidates).toEqual(expect.arrayContaining([
    expect.objectContaining({ file: "src/group.ts", start: 0 }),
    expect.objectContaining({ file: "src/main.ts", start: source.indexOf("(x: number) => x + 1") }),
  ]));
  expect(dispatch.candidates?.map(({ start }) => start)).not.toContain(source.indexOf("(x: number) => x + 2"));
  const other = calls.find(({ operand }) => operand === "other[key]")!;
  expect(other.candidates?.map(({ file }) => file)).not.toContain("src/group.ts");
});
