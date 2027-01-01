import { expect, it } from "@jest/globals";
import { openEngine, readLimits, typescript } from "../../engine/open";
import { SnapshotFileSystem, snapshotFromFiles } from "../../snapshot";
import { loadTs7Libraries } from "../../snapshot/ts7-libraries";
import { withArchitectureFixture } from "../../testing";
import { sourceTreeFactsKey, type ReviewSourceTree } from "../index";
import { requireQuerySession } from "../ts7-session";
import { collectIndex } from "./declarations";
import { originFor } from "./origins";
import { querySites } from "./semantics";
import { planSites } from "./sites";

function observe(source: string, dependencies: Record<string, string> = {}) {
  const snapshot = snapshotFromFiles({ "src/app.ts": source, ...dependencies });
  const engine = openEngine(snapshot, { providers: [typescript({ mode: "review" })] });
  const tree: ReviewSourceTree = engine.facts(sourceTreeFactsKey)[0]!;
  return { sites: tree.typescriptEvidence!.symbolSites, legacy: tree.symbolRelations! };
}

it("retains direct and local interface heritage alongside the type name occurrence", () => {
  const { sites } = observe([
    "import { Base } from './base';",
    "interface Local {}",
    "export interface Derived extends Base<number>, Local {}",
  ].join("\n"), { "src/base.ts": "export interface Base<T> { value: T }" });
  const heritage = sites.filter(({ kind }) => kind === "heritage");
  expect(heritage.map(({ text, target, route }) => [text, target?.name, route?.via])).toEqual([
    ["Base<number>", "Base", "direct"], ["Local", "Local", "local"],
  ]);
  expect(sites.find(({ kind, operand }) => kind === "type-reference" && operand === "Base"))
    .toMatchObject({ target: { name: "Base" }, span: { start: heritage[0]!.span.start } });
});

it("keeps routes to unindexed local declarations without binding unrelated missing values", () => {
  const { sites } = observe([
    "declare const input: any;",
    "const { field = 1 } = input;",
    "export const result = { absent, other: input.unknown };",
  ].join("\n"));
  for (const text of ["field = 1", "absent"]) {
    const local = sites.find((site) => site.text === text);
    expect(local?.route).toEqual({ via: "local", implementationFile: "src/app.ts", specifier: "" });
    expect(local?.target).toBeUndefined();
  }
  const missing = sites.find(({ text }) => text === "input.unknown");
  expect(missing).toBeDefined();
  expect(missing?.route).toBeUndefined();
});

it("preserves ambiguous property origins inside a longer call chain", () => {
  const source = [
    "interface Item { id: string }",
    "declare const item: Item, flag: boolean;",
    "const value = flag ? item : { id: 1 };",
    "value.id.toString();",
  ].join("\n");
  const { sites, legacy } = observe(source);
  const read = sites.find(({ operand }) => operand === "value.id");
  expect(read?.target).toBeUndefined();
  expect(read?.reason).toMatch(/Multiple declaration origins/u);
  expect(read?.candidates?.map(({ start }) => start)).toEqual(expect.arrayContaining([
    source.indexOf("id: string"), source.indexOf("id: 1"),
  ]));
  expect(legacy.find(({ operandText }) => operandText === "value.id")).toMatchObject({ targetText: "value.id" });
});

it("recovers a shared callable property from its own signature but never from a borrowed one", () => {
  const { sites, legacy } = observe([
    "interface Factory<T> { render: () => T }",
    "declare const factory: Factory<number> | Factory<string>;",
    "declare function borrowed(): Factory<number>['render'];",
    "factory.render(); borrowed()();",
  ].join("\n"));
  expect(legacy.find(({ operandText }) => operandText === "factory.render")?.target)
    .toMatchObject({ kind: "member", qualifiedName: "Factory.render" });
  expect(sites.find(({ operand }) => operand === "factory.render")?.selectedSignature?.line).toBe(1);
  const indirect = sites.find(({ operand }) => operand === "borrowed()");
  expect(indirect?.target).toBeUndefined();
  expect(indirect?.reason).toMatch(/signature does not establish/u);
  expect(legacy.find(({ operandText }) => operandText === "borrowed()")).toMatchObject({ targetText: "borrowed()" });
});

it("retains viable origins but refuses uniqueness after a declaration, selected signature or alternative is lost", () => {
  withArchitectureFixture({
    "src/input.ts": [
      "function direct() {}",
      "function selected() {}",
      "declare const either: (() => string) | (() => number);",
      "direct(); selected(); either();",
    ].join("\n"),
  }, (context) => {
    const session = requireQuerySession(context);
    const index = collectIndex(session, ["src/input.ts"]);
    const calls = planSites(index.nodes).filter(({ kind }) => kind === "call");
    expect(calls.map((site) => site.operand.getText())).toEqual(["direct", "selected", "either"]);
    const [direct, selected, either] = calls;
    const missing = { sourceFileId: "unavailable", index: 0, resolve: { *gen() { return undefined; } } };
    const [symbol] = session.symbols([direct.operand]);
    Object.defineProperty(symbol!, "declarations", { value: [...symbol!.declarations, missing] });
    const [signature] = session.resolvedSignatures([selected.node]);
    Object.defineProperty(signature!, "declaration", { value: missing });
    const [union] = session.typeGroups(session.types([either.operand]));
    const alternatives = session.typeMembers(union.constituents).map((member) => member.callSignatures[0]);
    expect(alternatives).toHaveLength(2);
    Object.defineProperty(alternatives[1], "declaration", { value: missing });

    const answers = querySites(session, index, calls);
    expect(answers.alternatives.get(either)).toHaveLength(1);
    const origins = calls.map((site) => originFor(site, answers, index, undefined));
    expect(origins[0].selected).toBeDefined();
    expect(origins[1].selected).toBeUndefined();
    expect(origins[2].candidates?.includes(answers.alternatives.get(either)![0])).toBe(true);
    for (const origin of origins) {
      expect(origin.target).toBeUndefined();
      expect(origin.reason).toMatch(/declaration is unavailable/u);
      expect(origin.candidates?.length).toBeGreaterThan(0);
    }
  });
});

it.each([
  { es5Only: true, library: "lib.es5.d.ts", line: 1079, signature: "new (message?: string): Error;" },
  {
    es5Only: false, library: "lib.es2022.error.d.ts", line: 27,
    signature: "new (message?: string, options?: ErrorOptions): Error;",
  },
])("retains the selected base constructor and its enclosing interface in $library", ({ es5Only, library, line, signature }) => {
  // The default review libraries merge ErrorConstructor, including the overload with optional ErrorOptions.
  const { legacy, sites } = observe(
    "class Failure extends Error { constructor(message: string) { super(message); } }",
    es5Only ? { "tsconfig.json": JSON.stringify({ compilerOptions: { lib: ["es5"] } }) } : {},
  );
  const file = `/__arch_engine_ts7__/lib/${library}`;
  const start = loadTs7Libraries().libraries.get(file)!.indexOf(signature);
  expect(start).toBeGreaterThan(0);
  expect(sites.find(({ operand }) => operand === "super")?.selectedSignature).toEqual({
    file, start, end: start + signature.length, line, column: 5, endLine: line, endColumn: 5 + signature.length,
  });
  expect(legacy.find(({ operandText }) => operandText === "super")).toMatchObject({
    external: true,
    target: { filePath: `typescript/lib/${library}`, line: line - 1, column: 1, kind: "interface", name: "ErrorConstructor" },
  });
});

it("keeps local RHS references in CommonJS writes without assigning a property value to its receiver", () => {
  const engine = openEngine(snapshotFromFiles({
    "src/entry.cjs": [
      "function run() {}",
      "const result = 42;",
      "exports.run = run;",
      "module.exports.result = result;",
    ].join("\n"),
  }), { providers: [typescript({ mode: "review" })] });
  const tree: ReviewSourceTree = engine.facts(sourceTreeFactsKey)[0]!;
  const sites = tree.typescriptEvidence!.symbolSites;
  for (const name of ["run", "result"]) {
    expect(sites.find(({ operand }) => operand === name)).toMatchObject({
      target: { file: "src/entry.cjs", name }, route: { via: "local" },
    });
    expect(tree.symbolRelations!.find(({ operandText }) => operandText === name)?.target?.name).toBe(name);
  }
  for (const operand of ["exports", "module.exports"]) {
    const receiver = sites.find((site) => site.operand === operand);
    expect(receiver).toBeDefined();
    expect(["run", "result"]).not.toContain(receiver?.target?.name);
  }
});

it("retains scoped package paths and limits only absent project candidates of ambiguous sites", () => {
  const snapshot = snapshotFromFiles({
    "app.ts": [
      "import { Thing } from '@scope/pkg';",
      "const made = new Thing();",
      "declare const union: Thing | Other | Error;",
      "union.message;",
    ].join("\n"),
    "support.d.ts": "interface Other { message: number }",
  });
  const root = `${snapshot.root}/node_modules`;
  const entry = `${root}/@scope/pkg`;
  const files = new Map([
    [`${entry}/package.json`, JSON.stringify({ name: "@scope/pkg", types: "index.d.ts" })],
    [`${entry}/index.d.ts`, "export declare class Thing { message: boolean; }"],
  ]);
  const input = new SnapshotFileSystem(snapshot, {
    fileExists: (name) => files.has(name),
    directoryExists: (name) => [root, `${root}/@scope`, entry].includes(name),
    readDirectory: () => [],
    realpath: (name) => name.replace(entry, "/store/pkg"),
    readFile: (name) => files.get(name),
  });
  const engine = openEngine(input, { providers: [typescript({ mode: "review" })] });
  const tree: ReviewSourceTree = engine.facts(sourceTreeFactsKey)[0]!;
  const sites = tree.typescriptEvidence!.symbolSites;
  expect(sites.find(({ kind }) => kind === "construct")?.externalPackage).toBe("@scope/pkg");
  expect(tree.symbolRelations!.find(({ kind }) => kind === "construct")).toMatchObject({
    external: true, target: { filePath: "@scope/pkg/index.d.ts", name: "Thing" },
  });
  const read = sites.find(({ text }) => text === "union.message")!;
  expect(read.target).toBeUndefined();
  expect(read.candidates?.map(({ file }) => file)).toEqual(expect.arrayContaining([
    "node_modules/@scope/pkg/index.d.ts", "support.d.ts", expect.stringMatching(/lib\.es5\.d\.ts$/u),
  ]));
  const limits = readLimits(engine).filter(({ location, relation }) => relation === "symbols" && location?.line === 4);
  expect(limits).toMatchObject([{
    kind: "uncaptured", targetFile: "support.d.ts", location: { file: "app.ts", line: 4, column: 1 },
  }]);
});
