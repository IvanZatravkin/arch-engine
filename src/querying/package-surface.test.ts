import { describe, expect, it } from "@jest/globals";

import { openEngine, typescript } from "../engine";
import { SnapshotFileSystem, createSnapshot } from "../snapshot";
import { withArchitectureFixture } from "../testing";

import { createPackageSurfaceQuery, packageSurfaceExtension, packageSurfaceFactsKey } from "./package-surface";

describe("captured package surface facts", () => {
  it("keeps conditional array targets and every alias to one declaration", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({
        name: "@demo/widgets",
        exports: {
          ".": { import: ["./index.ts", "./index.ts"] },
          "./button": "./lib.ts",
        },
      }),
      "src/index.ts": "export { thing as first, thing as second } from './lib';",
      "src/lib.ts": "/** Public API. */ export function thing(): void {}",
    }, (context) => {
      const [facts] = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context);
      expect(facts.entries.map(({ arrayOrdinals, conditionPath, state, subpath, target }) => ({
        arrayOrdinals, conditionPath, state, subpath, target,
      }))).toEqual([
        { arrayOrdinals: [0], conditionPath: ["import"], state: "resolved", subpath: ".", target: "./index.ts" },
        { arrayOrdinals: [1], conditionPath: ["import"], state: "resolved", subpath: ".", target: "./index.ts" },
        { arrayOrdinals: [], conditionPath: [], state: "resolved", subpath: "./button", target: "./lib.ts" },
      ]);
      expect(facts.declarations).toEqual([
        expect.objectContaining({
          documented: true,
          exportedAs: [
            { name: "first", subpath: "." },
            { name: "second", subpath: "." },
            { name: "thing", subpath: "./button" },
          ],
          filePath: "src/lib.ts",
          name: "thing",
        }),
      ]);
      for (const alias of facts.declarations[0]!.aliases.filter(({ subpath }) => subpath === ".")) {
        const line = context.files.text(alias.filePath)!.split("\n")[alias.line - 1]!;
        expect(line.slice(alias.column - 1, alias.endColumn - 1)).toBe(`thing as ${alias.name}`);
        expect(alias.filePath).toBe("src/index.ts");
      }
    });
  });

  it("keeps null blocks distinct from malformed and escaping targets", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({
        exports: { "./blocked": null, "./escape": "../outside.ts", "./bad": 7 },
        typesVersions: { ">=5": { "*": ["types/*"] } },
      }),
    }, (context) => {
      const [facts] = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context);
      expect(facts.entries.map(({ state, subpath }) => [subpath, state])).toEqual([
        ["./blocked", "blocked"],
        ["./escape", "escape"],
        ["./bad", "unknown"],
        ["./*", "pattern"],
      ]);
      expect(facts.entries.at(-1)).toEqual(expect.objectContaining({
        conditionPath: [">=5"], field: "typesVersions", subpath: "./*", target: "types/*",
      }));
    });
  });

  it("normalizes authored branches into package, entry, module, and exposed-declaration edges", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ name: "@demo/widgets", exports: { ".": { import: ["./index.ts", "./index.ts"] }, "./button": "./lib.ts", "./missing": "./missing.ts" } }),
      "src/index.ts": "export { thing as first, thing as second } from './lib'; export * from './unavailable';",
      "src/lib.ts": "/** Public API. */ export function thing(): void {}",
    }, (context) => {
      const extension = packageSurfaceExtension({ authoredRoot: "src" });
      const engine = openEngine(context.files, { providers: [typescript({ extensions: [extension], tsconfig: "tsconfig.json" })], cache: false });
      const pkg = engine.query().packages({ kind: "npm-package", name: "@demo/widgets" });
      const indexBranch = pkg.sites({ kind: "package-entry", text: "./index.ts" }).targets({ kind: "exposes" }).all();
      expect(indexBranch.items.map(({ name }) => name)).toEqual(["thing"]);
      expect(indexBranch.limits.some(({ kind }) => kind === "not-collected")).toBe(true);
      const neighboringBranch = pkg.sites({ kind: "package-entry", text: "./lib.ts" }).targets({ kind: "exposes" }).all();
      expect(neighboringBranch.items.map(({ name }) => name)).toEqual(["thing"]);
      expect(neighboringBranch.limits.some(({ kind }) => kind === "not-collected")).toBe(false);
      expect(engine.graph.relations(["entry-module"])).toHaveLength(3);
      expect(engine.graph.relations(["exposes"]).map(({ attrs }) => attrs?.alias).sort()).toEqual([
        "first", "first", "second", "second", "thing",
      ]);
      expect(engine.graph.relations(["exposes"]).every(({ attrs }) => attrs?.exportedAs === attrs?.alias)).toBe(true);
      for (const relation of engine.graph.relations(["exposes"]).filter(({ attrs }) => attrs?.exportedAs === "first" || attrs?.exportedAs === "second")) {
        expect(relation.location.file).toBe("src/index.ts");
        const line = context.files.text(relation.location.file)!.split("\n")[relation.location.line - 1]!;
        expect(line.slice(relation.location.column - 1, relation.location.endColumn! - 1)).toBe(`thing as ${relation.attrs?.exportedAs}`);
      }
      const missing = pkg.sites({ kind: "package-entry", text: "./missing.ts" }).targets({ kind: "exposes" }).explain();
      expect(missing.count).toBe(0);
      expect(missing.limits.some(({ detail }) => detail.includes("missing.ts"))).toBe(true);
      expect(engine.facts(packageSurfaceFactsKey)[0]?.declarations[0]?.exportedAs.filter(({ subpath }) => subpath === ".")).toEqual([
        { name: "first", subpath: "." }, { name: "second", subpath: "." },
      ]);
    });
  });

  it("registers an explicitly captured declaration entry and groups its public members", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ name: "@demo/types", exports: { ".": "./types/index.d.ts" } }),
      "src/index.ts": "export type { Widget } from '../types/index';",
      "types/index.d.ts": [
        "export declare class Widget extends Base {",
        "  value: string;",
        "  get label(): string;",
        "  set label(value: string);",
        "  run(value: string): string;",
        "  run(value: number): string;",
        "  private hidden: string;",
        "  protected internal: string;",
        "  #privateField: string;",
        "  constructor(public id: string);",
        "}",
        "declare class Base { inherited: string; }",
      ].join("\n"),
    }, (context) => {
      const extension = packageSurfaceExtension({ authoredRoot: "." });
      const engine = openEngine(context.files, { providers: [typescript({ extensions: [extension], tsconfig: "tsconfig.json" })], cache: false });
      const [fact] = engine.facts(packageSurfaceFactsKey);
      expect(fact?.entries[0]).toMatchObject({ module: "types/index.d.ts", state: "resolved" });
      const members = fact?.declarations.filter(({ kind }) => kind === "member") ?? [];
      expect(members.find(({ name }) => name === "label")?.locations).toHaveLength(2);
      expect(members.find(({ name }) => name === "run")?.locations).toHaveLength(2);
      expect(members.map(({ name }) => name)).toContain("id");
      expect(members.map(({ name }) => name)).not.toEqual(expect.arrayContaining(["hidden", "internal", "#privateField", "inherited"]));
      expect(engine.query().packages({ kind: "npm-package", name: "@demo/types" }).sites({ kind: "package-entry" })
        .targets({ kind: "entry-module" }).one().location.file).toBe("types/index.d.ts");
      expect(engine.query().packages({ kind: "npm-package", name: "@demo/types" }).sites({ kind: "package-entry" })
        .targets({ kind: "exposes" }).members({ name: "label" }).all().items).toHaveLength(2);
      expect(engine.query().packages({ kind: "npm-package", name: "@demo/types" }).sites({ kind: "package-entry" })
        .targets({ kind: "exposes" }).members({ name: "id" }).all().items).toHaveLength(1);
    }, { sourceRoots: ["src"] });
  });

  it("keeps conditional entries apart and retains nested array ordinals while omitting data targets", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({
        exports: {
          ".": [{ import: "./esm.ts" }, { require: "./cjs.ts" }],
          "./package.json": "./package.json",
          "./styles": "./styles.css",
        },
      }),
      "src/esm.ts": "export const esmOnly = 1;",
      "src/cjs.ts": "export const cjsOnly = 1;",
    }, (context) => {
      const [facts] = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context);
      expect(facts.entries.map(({ arrayOrdinals, conditionPath, subpath, target }) => ({ arrayOrdinals, conditionPath, subpath, target })))
        .toEqual([
          { arrayOrdinals: [0], conditionPath: ["import"], subpath: ".", target: "./esm.ts" },
          { arrayOrdinals: [1], conditionPath: ["require"], subpath: ".", target: "./cjs.ts" },
        ]);
      const extension = packageSurfaceExtension({ authoredRoot: "src" });
      const engine = openEngine(context.files, { providers: [typescript({ extensions: [extension], tsconfig: "tsconfig.json" })], cache: false });
      const pkg = engine.query().packages({ kind: "npm-package" });
      expect(pkg.sites({ kind: "package-entry", text: "./esm.ts" }).targets({ kind: "exposes" }).all().items.map(({ name }) => name))
        .toEqual(["esmOnly"]);
      expect(pkg.sites({ kind: "package-entry", text: "./cjs.ts" }).targets({ kind: "exposes" }).all().items.map(({ name }) => name))
        .toEqual(["cjsOnly"]);
      expect(engine.graph.relations(["entry-module"])).toHaveLength(2);
    });
  });

  it("groups top-level overloads and excludes implementation-only JSDoc", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: { ".": "./parse.ts" } }),
      "src/parse.ts": [
        "export function parse(value: string): string;",
        "export function parse(value: number): string;",
        "/** Implementation only. */",
        "export function parse(value: string | number): string { return String(value); }",
      ].join("\n"),
    }, (context) => {
      const [facts] = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context);
      expect(facts.declarations.filter(({ name }) => name === "parse")).toEqual([
        expect.objectContaining({ documented: false, locations: [
          expect.objectContaining({ line: 1 }), expect.objectContaining({ line: 2 }), expect.objectContaining({ line: 4 }),
        ] }),
      ]);
    });
  });

  it("registers concrete typesVersions sources and preserves wildcard patterns without inventing aliases", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({
        types: "./types/index.d.ts",
        typesVersions: { "*": { "./v2": ["./types/v2.d.ts"], "./v3/*": ["./types/v3.d.ts"] } },
      }),
      "types/index.d.ts": "export interface Current {}",
      "types/v2.d.ts": "export interface Versioned {}",
      "types/v3.d.ts": "export interface Patterned {}",
      "src/index.ts": "export const clean = 1;",
    }, (context) => {
      const extension = packageSurfaceExtension({ authoredRoot: "." });
      const engine = openEngine(context.files, { providers: [typescript({ extensions: [extension], tsconfig: "tsconfig.json" })], cache: false });
      const facts = engine.facts(packageSurfaceFactsKey)[0]!;
      expect(facts.entries.map(({ field, module, state, subpath }) => ({ field, module, state, subpath }))).toEqual([
        { field: "types", module: "types/index.d.ts", state: "resolved", subpath: "." },
        { field: "typesVersions", module: "types/v2.d.ts", state: "resolved", subpath: "./v2" },
        { field: "typesVersions", module: undefined, state: "pattern", subpath: "./v3/*" },
      ]);
      expect(facts.declarations.map(({ name }) => name)).toEqual(["Current", "Versioned"]);
      expect(facts.declarations.find(({ name }) => name === "Versioned")?.exportedAs).toEqual([{ name: "Versioned", subpath: "./v2" }]);
      expect(facts.declarations.find(({ name }) => name === "Patterned")).toBeUndefined();
      expect(engine.query().declarations({ name: "clean" }).expect(1).ok).toBe(true);
    }, { sourceRoots: ["src"] });
  });

  it("marks transitive, named, ambiguous and export-equals surfaces incomplete while keeping known names", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: { ".": "./index.ts", "./explicit": "./explicit.ts", "./legacy": "./legacy.d.ts" } }),
      "src/index.ts": "export * from './mid'; export { absent } from './clean'; export * from './a'; export * from './b';",
      "src/explicit.ts": "export * from './a'; export * from './b'; export { duplicate } from './a';",
      "src/mid.ts": "export * from './unavailable';",
      "src/clean.ts": "export const clean = 1;",
      "src/a.ts": "export const duplicate = 1; export const fromA = 1;",
      "src/b.ts": "export const duplicate = 2; export const fromB = 1;",
      "src/legacy.d.ts": "declare const legacy: {}; export = legacy;",
    }, (context) => {
      const extension = packageSurfaceExtension({ authoredRoot: "src" });
      const engine = openEngine(context.files, { providers: [typescript({ extensions: [extension], tsconfig: "tsconfig.json" })], cache: false });
      const pkg = engine.query().packages({ kind: "npm-package" });
      const surface = pkg.sites({ kind: "package-entry", text: "./index.ts" }).targets({ kind: "exposes" }).all();
      expect(surface.items.map(({ name }) => name).sort()).toEqual(["fromA", "fromB"]);
      expect(surface.limits.some(({ kind }) => kind === "not-collected")).toBe(true);
      const explicitlyResolved = pkg.sites({ kind: "package-entry", text: "./explicit.ts" }).targets({ kind: "exposes" }).all();
      expect(explicitlyResolved.items.map(({ name }) => name).sort()).toEqual(["duplicate", "fromA", "fromB"]);
      expect(explicitlyResolved.limits.some(({ kind }) => kind === "not-collected")).toBe(false);
      expect(engine.facts(packageSurfaceFactsKey)[0]?.declarations.find(({ aliases, name }) =>
        name === "duplicate" && aliases.some(({ subpath }) => subpath === "./explicit"))?.filePath).toBe("src/a.ts");
      expect(pkg.sites({ kind: "package-entry", text: "./legacy.d.ts" }).all().limits.some(({ kind }) => kind === "not-collected")).toBe(true);
      expect(engine.query().declarations({ name: "clean" }).expect(1).ok).toBe(true);
    }, { sourceRoots: ["src"] });
  });

  it("treats omitted higher-priority files and directories as unknown instead of falling back", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: { ".": "./index.ts", "./sub": "./sub/entry.ts" } }),
      "src/index.ts": "export const preferred = true;",
      "src/index.d.ts": "export declare const fallback: true;",
      "src/sub/entry.ts": "export const preferredSubpath = true;",
      "src/sub/entry.d.ts": "export declare const fallbackSubpath: true;",
    }, (context) => {
      const withLimits = (uncaptured: readonly { kind: "directory" | "file"; path: string; reason: "too-large" }[]) => {
        const files = Object.fromEntries(Object.entries(context.files.snapshot.files).filter(([file]) =>
          !uncaptured.some(({ kind, path: omitted }) => file === omitted || (kind === "directory" && file.startsWith(`${omitted}/`)))));
        const snapshot = createSnapshot({
          files, label: "omitted-entry-test", root: context.rootDirectory, source: "memory", uncaptured,
        });
        return { ...context, files: new SnapshotFileSystem(snapshot) };
      };
      const fileOmitted = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(withLimits([
        { kind: "file", path: "src/index.ts", reason: "too-large" },
      ]))[0];
      expect(fileOmitted.entries.find(({ target }) => target === "./index.ts")?.state).toBe("unknown");
      const directoryOmitted = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(withLimits([
        { kind: "directory", path: "src/sub", reason: "too-large" },
      ]))[0];
      expect(directoryOmitted.entries.find(({ target }) => target === "./sub/entry.ts")?.state).toBe("unknown");
      const complete = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context)[0];
      expect(complete.entries.map(({ state }) => state)).toEqual(["resolved", "resolved"]);
    });
  });

  it("scopes an invalid nested package manifest to its own source tree", () => {
    withArchitectureFixture({
      "packages/sub/package.json": "{broken",
      "packages/sub/src/clean.ts": "export const clean = 1;",
      "packages/other/src/clean.ts": "export const clean = 2;",
    }, (context) => {
      const extension = packageSurfaceExtension({ authoredRoot: "packages/sub/src", manifestPath: "packages/sub/package.json" });
      const engine = openEngine(context.files, { providers: [typescript({ extensions: [extension], tsconfig: "tsconfig.json" })], cache: false });
      const affected = engine.query().files("packages/sub/src/clean.ts").declarations().sources({ kind: "exposes" }).expect(0);
      const neighboring = engine.query().files("packages/other/src/clean.ts").declarations().sources({ kind: "exposes" }).expect(0);
      expect(affected.ok).toBe(false);
      expect(affected.limits.some(({ kind }) => kind === "not-collected")).toBe(true);
      expect(neighboring.ok).toBe(true);
    }, { sourceRoots: ["packages"] });
  });
});
