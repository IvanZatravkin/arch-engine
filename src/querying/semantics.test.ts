import { describe, expect, it } from "@jest/globals";

import { withArchitectureFixture } from "../testing";

import {
  collectFactCatalog,
  createCodebaseModel,
  sourceTreeQuery,
  type CodebaseModel,
  type QueryContext,
} from "./index";

const modelFor = (files: Readonly<Record<string, string>>): CodebaseModel =>
  withArchitectureFixture(files, (context: QueryContext) =>
    createCodebaseModel(collectFactCatalog(context, [sourceTreeQuery])),
  );

describe("generic runtime query semantics", () => {
  it("retains object observations for selected JavaScript outside the compiler program", () => {
    const model = modelFor({
      "src/options.js": "const read = () => ({ value: 1 }); export const options = { input: { main: 'entry.ts' }, plugins: [() => true], count: 3, nested: read().value };",
    });
    expect(model.objectMaps.toArray()).toEqual([
      expect.objectContaining({ filePath: "src/options.js", name: "options", entries: [
        expect.objectContaining({ key: "input", target: undefined }),
        expect.objectContaining({ key: "plugins", target: undefined }),
        expect.objectContaining({ key: "count", value: 3 }),
        expect.objectContaining({ key: "nested", target: undefined }),
      ] }),
    ]);
  });

  it("distinguishes a library freeze from a local method and retains literal keys and shorthand identities", () => {
    const model = modelFor({
      "src/values.ts": [
        "const local = 3, key = 'entry' as const;",
        "export const map = Object.freeze({ [key]: local, local, '__proto__': local });",
      ].join("\n"),
      "src/shadow.ts": "const Object = { freeze: (v: unknown) => v }; export const hidden = Object.freeze({x: 1});",
      "src/unchecked.js": "export const indirect = Object.freeze({x: 1});",
    });
    const target = { filePath: "src/values.ts", kind: "variable", name: "local" };
    // The shadowing literal is a map in its own right. Its freeze result is not.
    expect(model.objectMaps.toArray()).toEqual([{
      filePath: "src/shadow.ts", name: "Object", exported: false, entries: [
        { key: "freeze", line: 1, column: 18, target: undefined },
      ],
    }, {
      filePath: "src/values.ts", name: "map", exported: true, entries: [
        expect.objectContaining({ key: "entry", value: 3, target }),
        expect.objectContaining({ key: "local", value: 3, target }),
        expect.objectContaining({ key: "'__proto__'", target: undefined }),
      ],
    }]);
  });

  it("keeps merged-declaration inheritance and object maps grouped by file and map in both modes", () => {
    withArchitectureFixture({
      "src/class-merge.ts": [
        "interface Parent {}",
        "class Root {}",
        "interface Root extends Parent {}",
        "class Child extends Root {}",
      ].join("\n"),
      "src/interface-merge.ts": [
        "interface Shape { a: number }",
        "interface Shape { b: string }",
        "class Box implements Shape {}",
      ].join("\n"),
      "src/namespace-merge.ts": [
        "class Base {}",
        "namespace Base { export const marker = 1 }",
        "class Sub extends Base {}",
        "export const handlers = { run: Base };",
      ].join("\n"),
      "src/overloads.ts": [
        "function handle(value: string): string;",
        "function handle(value: number): number;",
        "function handle(value: string | number) { return value; }",
        "export const HANDLERS = { run: handle };",
      ].join("\n"),
    }, (context) => {
      const ordinaryContext = { ...context, includeHeritageKinds: true };
      const [ordinary] = sourceTreeQuery.collect(ordinaryContext);
      const [review] = sourceTreeQuery.collect({
        ...ordinaryContext, includeTypeImportEdges: true, includeEndPositions: true,
      });
      const inheritance = [
        ["src/class-merge.ts", "Child", { filePath: "src/class-merge.ts", kind: "class", name: "Root" }, true],
        ["src/interface-merge.ts", "Box", { filePath: "src/interface-merge.ts", kind: "interface", name: "Shape" }, true],
        ["src/namespace-merge.ts", "Sub", { filePath: "src/namespace-merge.ts", kind: "class", name: "Base" }, true],
      ];
      const resolvedInheritance = (tree: typeof ordinary) => tree.inheritance.map(({ derived, base, resolved }) =>
        [derived.filePath, derived.name, base, resolved]);
      const objectMaps = [
        ["src/namespace-merge.ts", "handlers", [["run", { filePath: "src/namespace-merge.ts", kind: "class", name: "Base" }]]],
        ["src/overloads.ts", "HANDLERS", [["run", { filePath: "src/overloads.ts", kind: "function", name: "handle" }]]],
      ];
      const resolvedObjectMaps = (tree: typeof ordinary) => tree.objectMaps.map(({ filePath, name, entries }) =>
        [filePath, name, entries.map(({ key, target }) => [key, target])]);
      expect(resolvedInheritance(ordinary)).toEqual(inheritance);
      expect(resolvedInheritance(review)).toEqual(inheritance);
      expect(resolvedObjectMaps(ordinary)).toEqual(objectMaps);
      expect(resolvedObjectMaps(review)).toEqual(objectMaps);
    });
  });

  it.each([
    {
      name: "merged interfaces in implements",
      source: [
        "interface Shape { a: number }",
        "interface Shape { b: string }",
        "class Box implements Shape {}",
      ].join("\n"),
      inheritance: [["Box", { filePath: "src/app.ts", kind: "interface", name: "Shape" }, true]],
      objectMaps: [],
    },
    {
      name: "class merged with namespace in extends and object map",
      source: [
        "class Base {}",
        "namespace Base { export const marker = 1 }",
        "class Sub extends Base {}",
        "export const HANDLERS = { run: Base };",
      ].join("\n"),
      inheritance: [["Sub", { filePath: "src/app.ts", kind: "class", name: "Base" }, true]],
      objectMaps: [["src/app.ts", "HANDLERS", [["run", { filePath: "src/app.ts", kind: "class", name: "Base" }]]]],
    },
    {
      name: "class merged with extending interface across multiple bases",
      source: [
        "interface Extra {}",
        "interface Parent {}",
        "class Root {}",
        "interface Root extends Parent {}",
        "class Child extends Root {}",
        "interface Child extends Extra {}",
      ].join("\n"),
      inheritance: [["Child", { filePath: "src/app.ts", kind: "class", name: "Root" }, true]],
      objectMaps: [],
    },
    {
      name: "overloaded function in an object map",
      source: [
        "function handle(value: string): string;",
        "function handle(value: number): number;",
        "function handle(value: string | number) { return value; }",
        "export const HANDLERS = { run: handle };",
      ].join("\n"),
      inheritance: [],
      objectMaps: [["src/app.ts", "HANDLERS", [["run", { filePath: "src/app.ts", kind: "function", name: "handle" }]]]],
    },
    {
      name: "union member in an object map",
      source: [
        "class Alpha { run() {} }",
        "class Beta { run() {} }",
        "declare const picked: Alpha | Beta;",
        "export const HANDLERS = { run: picked.run };",
      ].join("\n"),
      inheritance: [],
      objectMaps: [["src/app.ts", "HANDLERS", [["run", undefined]]]],
    },
    {
      name: "static method reference in an object map",
      source: "class H { static run() {} } export const m = { run: H.run }",
      inheritance: [],
      objectMaps: [["src/app.ts", "m", [["run", { filePath: "src/app.ts", kind: "member", name: "run", qualifiedName: "H.run" }]]]],
    },
    {
      name: "enum member reference in an object map",
      source: "enum E { A } const m = { a: E.A }",
      inheritance: [],
      objectMaps: [["src/app.ts", "m", [["a", undefined]]]],
    },
    {
      name: "dynamic element-access call in an object map",
      source: "function f(){return 1} declare const t: Record<string, typeof f>; declare const k: string; const m = {v: t[k]()}",
      inheritance: [],
      objectMaps: [["src/app.ts", "m", [["v", undefined]]]],
    },
    {
      name: "class merged with namespace in implements",
      source: [
        "class Base {}",
        "namespace Base { export const marker = 1 }",
        "class Box implements Base {}",
      ].join("\n"),
      inheritance: [["Box", { filePath: "src/app.ts", kind: "class", name: "Base" }, true]],
      objectMaps: [],
    },
    {
      name: "class merged with extending interface in implements",
      source: [
        "interface Parent {}",
        "class Root {}",
        "interface Root extends Parent {}",
        "class Box implements Root {}",
      ].join("\n"),
      inheritance: [["Box", { filePath: "src/app.ts", kind: "class", name: "Root" }, true]],
      objectMaps: [],
    },
    {
      name: "class extending library type merged with interface extending local type",
      source: [
        "interface LocalExtra { extra: number }",
        "class Derived extends Error {}",
        "interface Derived extends LocalExtra {}",
      ].join("\n"),
      inheritance: [["Derived", undefined, false]],
      objectMaps: [],
    },
    {
      name: "plain single-declaration control",
      source: [
        "interface Contract { run(): void }",
        "class PlainBase {}",
        "class PlainChild extends PlainBase implements Contract { run() {} }",
        "function run() {}",
        "export const HANDLERS = { run };",
      ].join("\n"),
      inheritance: [
        ["PlainChild", { filePath: "src/app.ts", kind: "class", name: "PlainBase" }, true],
        ["PlainChild", { filePath: "src/app.ts", kind: "interface", name: "Contract" }, true],
      ],
      objectMaps: [["src/app.ts", "HANDLERS", [["run", { filePath: "src/app.ts", kind: "function", name: "run" }]]]],
    },
  ])("agrees between ordinary and review modes for $name", ({ source, inheritance, objectMaps }) => {
    withArchitectureFixture({ "src/app.ts": source }, (context) => {
      const ordinaryContext = { ...context, includeHeritageKinds: true };
      const [ordinary] = sourceTreeQuery.collect(ordinaryContext);
      const [review] = sourceTreeQuery.collect({
        ...ordinaryContext, includeTypeImportEdges: true, includeEndPositions: true,
      });
      const resolvedInheritance = (tree: typeof ordinary) => tree.inheritance.map(({ derived, base, resolved }) =>
        [derived.name, base, resolved]);
      const resolvedObjectMaps = (tree: typeof ordinary) => tree.objectMaps.map(({ filePath, name, entries }) =>
        [filePath, name, entries.map(({ key, target }) => [key, target])]);
      expect(resolvedInheritance(ordinary)).toEqual(inheritance);
      expect(resolvedInheritance(review)).toEqual(inheritance);
      expect(resolvedObjectMaps(ordinary)).toEqual(objectMaps);
      expect(resolvedObjectMaps(review)).toEqual(objectMaps);
    });
  });

  it("retains runtime edges for mixed value and type imports", () => {
    const model = modelFor({
      "src/consumer.ts": "import Runtime, { type Shape } from \"./value\"; export const result = Runtime;",
      "src/value.ts": "export default true; export interface Shape {}",
    });

    expect(model.moduleEdges.runtime().from("src/consumer.ts").toArray()).toEqual([
      expect.objectContaining({ kind: "import", target: "src/value.ts", typeOnly: false }),
    ]);
  });

  it("keeps explicit value re-exports runtime beside type-only export stars", () => {
    const model = modelFor({
      "src/barrel.ts": "export type * from \"./values\"; export { Value } from \"./values\";",
      "src/values.ts": "export enum Value { One }",
    });

    expect(model.moduleEdges.from("src/barrel.ts").toArray().map(({ typeOnly }) => typeOnly)).toEqual([true, false]);
    expect(model.moduleEdges.runtime().from("src/barrel.ts").toArray()).toEqual([
      expect.objectContaining({ kind: "re-export", target: "src/values.ts", typeOnly: false }),
    ]);
    expect(model.exports.filter(({ exportedName, sourceFile, typeOnly }) =>
      sourceFile === "src/barrel.ts" && exportedName === "Value" && !typeOnly,
    ).toArray()).toEqual([
      expect.objectContaining({
        kind: "re-export",
        target: { filePath: "src/values.ts", kind: "enum", name: "Value" },
        typeOnly: false,
      }),
    ]);
  });
});
