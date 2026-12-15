import { describe, expect, it } from "@jest/globals";

import { openEngine, typescript } from "../../engine";
import { withArchitectureFixture } from "../../testing";

import { createPackageSurfaceQuery, packageSurfaceExtension, packageSurfaceFactsKey } from ".";

describe("package export resolution", () => {
  it("resolves transitive stars at each entry, honoring explicit winners and diamond identity", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: {
        "./winner": "./winner.ts", "./plain": "./plain.ts", "./direct": "./direct.ts",
        "./diamond": "./diamond.ts", "./cycle": "./cycle-a.ts", "./clean": "./clean.ts",
      } }),
      "src/winner.ts": "export * from './mid'; export { duplicate } from './a';",
      "src/plain.ts": "export * from './mid';",
      "src/direct.ts": "export * from './a'; export * from './b';",
      "src/mid.ts": "export * from './a'; export * from './b';",
      "src/diamond.ts": "export * from './left'; export * from './right';",
      "src/left.ts": "export { shared } from './leaf';",
      "src/right.ts": "export { shared } from './leaf';",
      "src/leaf.ts": "export const shared = 1;",
      "src/cycle-a.ts": "export * from './cycle-b'; export const fromCycle = 1;",
      "src/cycle-b.ts": "export * from './cycle-a';",
      "src/clean.ts": "export * from './a';",
      "src/a.ts": "export const duplicate = 1; export const fromA = 1;",
      "src/b.ts": "export const duplicate = 2; export const fromB = 1;",
    }, (context) => {
      const engine = openEngine(context.files, {
        providers: [typescript({ extensions: [packageSurfaceExtension({ authoredRoot: "src" })], tsconfig: "tsconfig.json" })],
        cache: false,
      });
      const pkg = engine.query().packages({ kind: "npm-package" });
      const entry = (name: string) => pkg.sites({ kind: "package-entry", text: name }).targets({ kind: "exposes" }).all();
      const winner = entry("./winner.ts");
      expect(winner.items.map(({ name }) => name).sort()).toEqual(["duplicate", "fromA", "fromB"]);
      expect(pkg.sites({ kind: "package-entry", text: "./winner.ts" }).targets({ kind: "exposes" }).expect(3).ok).toBe(true);

      for (const name of ["./plain.ts", "./direct.ts"]) {
        const ambiguous = entry(name);
        expect(ambiguous.items.map(({ name: exposed }) => exposed).sort()).toEqual(["fromA", "fromB"]);
        expect(pkg.sites({ kind: "package-entry", text: name }).targets({ kind: "exposes" }).expect(2).ok).toBe(false);
        expect(ambiguous.limits.some(({ kind, detail }) => kind === "not-collected" && detail.includes("ambiguous star export duplicate"))).toBe(true);
      }

      for (const [name, exported] of [["./diamond.ts", "shared"], ["./cycle-a.ts", "fromCycle"], ["./clean.ts", "duplicate"], ["./clean.ts", "fromA"]]) {
        const resolved = entry(name);
        expect(resolved.items.map(({ name: exposed }) => exposed)).toContain(exported);
        expect(resolved.limits.some(({ kind }) => kind === "not-collected")).toBe(false);
      }
      expect(engine.facts(packageSurfaceFactsKey)[0]?.declarations.find(({ name, aliases }) =>
        name === "duplicate" && aliases.some(({ subpath }) => subpath === "./winner"))?.filePath).toBe("src/a.ts");
    });
  });

  it("accepts local value and type export lists without treating them as unresolved re-exports", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: { ".": "./index.ts" } }),
      "src/index.ts": "const value = 1; interface Shape { value: number } export { value }; export type { Shape };",
    }, (context) => {
      const engine = openEngine(context.files, {
        providers: [typescript({ extensions: [packageSurfaceExtension({ authoredRoot: "src" })], tsconfig: "tsconfig.json" })],
        cache: false,
      });
      const result = engine.query().packages({ kind: "npm-package" }).sites({ kind: "package-entry" })
        .targets({ kind: "exposes" }).all();
      expect(result.items.some(({ kind, name }) => kind === "declaration" && name === "value")).toBe(true);
      expect(result.items.some(({ kind, name, qualifiedName }) => kind === "member" && name === "value" && qualifiedName === "Shape.value"))
        .toBe(true);
      expect(result.limits.filter(({ kind }) => kind !== "dependency-types-off")).toEqual([]);
    });
  });

  it("uses class overload signatures for member locations and documentation", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: { ".": "./index.ts" } }),
      "src/index.ts": [
        "export class Widget {",
        "  /** Visible API. */",
        "  execute(value: string): string;",
        "  execute(value: number): string;",
        "  /** Implementation only. */",
        "  execute(value: string | number): string { return String(value); }",
        "  silent(value: string): string;",
        "  silent(value: number): string;",
        "  /** Implementation only. */",
        "  silent(value: string | number): string { return String(value); }",
        "}",
      ].join("\n"),
    }, (context) => {
      const [facts] = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context);
      const execute = facts.declarations.find(({ qualifiedName }) => qualifiedName === "Widget.execute");
      expect(execute?.locations.map(({ line }) => line)).toEqual([3, 4, 6]);
      expect(execute?.documented).toBe(true);
      const silent = facts.declarations.find(({ qualifiedName }) => qualifiedName === "Widget.silent");
      expect(silent?.locations.map(({ line }) => line)).toEqual([7, 8, 10]);
      expect(silent?.documented).toBe(false);
    });
  });

  it("tracks ambiguous exports through exposed namespaces and their dependency closure", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: {
        "./star": "./star.ts", "./imported": "./imported.ts", "./named": "./named.ts",
        "./chained": "./chained.ts", "./broken": "./broken.ts", "./clean": "./clean.ts",
      } }),
      "src/star.ts": "export * as ns from './mid';",
      "src/imported.ts": "import * as ns from './mid'; export { ns };",
      "src/named.ts": "export { ns as renamed } from './imported';",
      "src/chained.ts": "export * as chain from './named';",
      "src/broken.ts": "import * as ns from './broken-mid'; export { ns };",
      "src/mid.ts": "export * from './a'; export * from './b';",
      "src/broken-mid.ts": "export * from './mid'; export * from './missing'; export const ok = 1;",
      "src/clean.ts": "export * from './a';",
      "src/a.ts": "export const duplicate = 1; export const fromA = 1;",
      "src/b.ts": "export const duplicate = 2; export const fromB = 1;",
    }, (context) => {
      const engine = openEngine(context.files, {
        providers: [typescript({ extensions: [packageSurfaceExtension({ authoredRoot: "src" })], tsconfig: "tsconfig.json" })],
        cache: false,
      });
      const pkg = engine.query().packages({ kind: "npm-package" });
      const entry = (name: string) => pkg.sites({ kind: "package-entry", text: name }).targets({ kind: "exposes" }).all();
      const packageFacts = engine.facts(packageSurfaceFactsKey)[0]!;
      for (const [name, prefix] of [
        ["./star.ts", "ns"], ["./imported.ts", "ns"], ["./named.ts", "renamed"], ["./chained.ts", "chain.renamed"],
      ]) {
        const result = entry(name);
        const aliases = packageFacts.declarations.filter(({ aliases }) => aliases.some(({ subpath }) => subpath === name.replace(/\.ts$/, "")))
          .flatMap(({ aliases }) => aliases.map(({ name: alias }) => alias));
        expect(result.items.map(({ name: item }) => item)).toEqual(expect.arrayContaining(["fromA", "fromB"]));
        expect(aliases).toContain(`${prefix}.fromA`);
        expect(aliases).toContain(`${prefix}.fromB`);
        expect(aliases).not.toContain(`${prefix}.duplicate`);
        expect(result.limits.some(({ kind, detail }) => kind === "not-collected" && detail.includes("ambiguous star export duplicate")))
          .toBe(true);
      }
      const broken = entry("./broken.ts");
      expect(broken.items.map(({ name }) => name)).toContain("ok");
      const brokenAliases = packageFacts.declarations.flatMap(({ aliases }) => aliases).filter(({ subpath }) => subpath === "./broken");
      expect(brokenAliases.map(({ name }) => name)).toContain("ns.ok");
      expect(brokenAliases.map(({ name }) => name)).not.toContain("ns.duplicate");
      expect(packageFacts.entries.find(({ subpath }) => subpath === "./broken")?.relatedFiles).toContain("src/broken-mid.ts");
      expect(packageFacts.entries.find(({ subpath }) => subpath === "./broken")?.incomplete)
        .toContain("src/broken-mid.ts has an unresolved re-export ./missing");
      expect(broken.limits.some(({ kind }) => kind === "not-collected")).toBe(true);
      const clean = entry("./clean.ts");
      expect(clean.items.map(({ name }) => name)).toContain("duplicate");
      expect(clean.limits.some(({ kind }) => kind === "not-collected")).toBe(false);
    });
  });

  it("does not call an explicit type and value merge an ambiguous star export", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: { ".": "./index.ts" } }),
      "src/index.ts": "export type { Foo } from './types'; export const Foo = 1;",
      "src/types.ts": "export interface Foo { value: number }",
    }, (context) => {
      const engine = openEngine(context.files, {
        providers: [typescript({ extensions: [packageSurfaceExtension({ authoredRoot: "src" })], tsconfig: "tsconfig.json" })],
        cache: false,
      });
      const result = engine.query().packages({ kind: "npm-package" }).sites({ kind: "package-entry" })
        .targets({ kind: "exposes" }).all();
      expect(result.items.filter(({ kind, name }) => kind === "declaration" && name === "Foo").map(({ subkind }) => subkind).sort())
        .toEqual(["interface", "variable"]);
      expect(result.limits.filter(({ kind }) => kind === "not-collected")).toEqual([]);
      expect(engine.facts(packageSurfaceFactsKey)[0]?.entries[0]?.incomplete).toBeUndefined();
    });
  });

  it("withholds named re-exports from ambiguous barrels through renamed chains", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: { "./named": "./named.ts", "./chained": "./chained.ts", "./clean": "./clean.ts" } }),
      "src/named.ts": "export { duplicate, fromA as retained } from './mid';",
      "src/chained.ts": "export { duplicate as renamed } from './named';",
      "src/clean.ts": "export { fromA } from './a';",
      "src/mid.ts": "export * from './a'; export * from './b';",
      "src/a.ts": "export const duplicate = 1; export const fromA = 1;",
      "src/b.ts": "export const duplicate = 2; export const fromB = 1;",
    }, (context) => {
      const engine = openEngine(context.files, {
        providers: [typescript({ extensions: [packageSurfaceExtension({ authoredRoot: "src" })], tsconfig: "tsconfig.json" })],
        cache: false,
      });
      const pkg = engine.query().packages({ kind: "npm-package" });
      const entry = (name: string) => pkg.sites({ kind: "package-entry", text: name }).targets({ kind: "exposes" }).all();
      const facts = engine.facts(packageSurfaceFactsKey)[0]!;
      const named = entry("./named.ts");
      const namedAliases = facts.declarations.flatMap(({ aliases }) => aliases).filter(({ subpath }) => subpath === "./named");
      expect(namedAliases.map(({ name }) => name)).toContain("retained");
      expect(named.items.map(({ name }) => name)).not.toContain("duplicate");
      expect(named.limits.some(({ kind, detail }) => kind === "not-collected" && detail.includes("ambiguous star export duplicate")))
        .toBe(true);
      const chained = entry("./chained.ts");
      const chainedAliases = facts.declarations.flatMap(({ aliases }) => aliases).filter(({ subpath }) => subpath === "./chained");
      expect(chainedAliases.map(({ name }) => name)).not.toContain("renamed");
      expect(chained.limits.some(({ kind, detail }) => kind === "not-collected" && detail.includes("ambiguous star export renamed")))
        .toBe(true);
      const clean = entry("./clean.ts");
      expect(clean.items.map(({ name }) => name)).toEqual(["fromA"]);
      expect(clean.limits.some(({ kind }) => kind === "not-collected")).toBe(false);
    });
  });
});
