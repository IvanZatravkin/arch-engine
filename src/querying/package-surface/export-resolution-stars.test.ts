import { describe, expect, it } from "@jest/globals";

import { openEngine, typescript } from "../../engine";
import { withArchitectureFixture } from "../../testing";

import { createPackageSurfaceQuery, packageSurfaceExtension, packageSurfaceFactsKey } from ".";
import { packageSupportSources } from "./support-sources";

describe("package export resolution stars and wildcards", () => {
  it("propagates ambiguity through mixed named, star, and exposed namespace edges", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: {
        "./star-over-named": "./star-over-named.ts",
        "./named-over-star-over-named": "./named-over-star-over-named.ts",
        "./namespace-over-star-over-named": "./namespace-over-star-over-named.ts",
        "./winner": "./winner.ts",
        "./clean": "./clean.ts",
        "./star-over-default-named": "./star-over-default-named.ts",
        "./mixed-missing-star": "./mixed-missing-star.ts",
      } }),
      "src/named.ts": "export { duplicate as ambiguousAlias, fromA as retained, fromB as retainedB } from './mid';",
      "src/star-over-named.ts": "export * from './named';",
      "src/named-over-star-over-named.ts": "export { ambiguousAlias as finalAlias, retained, retainedB } from './star-over-named';",
      "src/namespace-over-star-over-named.ts": "export * as ns from './star-over-named';",
      "src/winner.ts": "export * from './named'; export { duplicate as ambiguousAlias } from './a';",
      "src/clean.ts": "export * from './a';",
      "src/default-named-ambig.ts": "export { duplicate as default } from './mid';",
      "src/star-over-default-named.ts": "export * from './default-named-ambig';",
      "src/mixed-missing-star.ts": "export * from './missing'; export * from './named';",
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
      const aliasesFor = (subpath: string) => facts.declarations.flatMap(({ aliases }) => aliases)
        .filter(({ subpath: aliasSubpath }) => aliasSubpath === subpath);

      for (const [subpath, ambiguousName, allowedAliases] of [
        ["./star-over-named", "ambiguousAlias", ["retained", "retainedB"]],
        ["./named-over-star-over-named", "finalAlias", ["retained", "retainedB"]],
      ] as const) {
        const result = entry(`${subpath}.ts`);
        expect(result.items.map(({ name }) => name).sort()).toEqual(["fromA", "fromB"]);
        expect(result.items.map(({ name }) => name)).not.toContain("duplicate");
        const aliases = aliasesFor(subpath).map(({ name }) => name);
        for (const allowedAlias of allowedAliases) expect(aliases).toContain(allowedAlias);
        expect(aliases).not.toContain(ambiguousName);
        expect(result.limits.some(({ kind, detail }) => kind === "not-collected" && detail.includes("ambiguous star export")))
          .toBe(true);
        expect(pkg.sites({ kind: "package-entry", text: `${subpath}.ts` }).targets({ kind: "exposes" }).expect(2).ok)
          .toBe(false);
      }

      const namespace = entry("./namespace-over-star-over-named.ts");
      const namespaceAliases = aliasesFor("./namespace-over-star-over-named").map(({ name }) => name);
      expect(namespace.items.map(({ name }) => name)).toContain("fromA");
      expect(namespace.items.map(({ name }) => name)).toContain("fromB");
      expect(namespace.items.map(({ name }) => name)).not.toContain("duplicate");
      expect(namespaceAliases).toContain("ns.retained");
      expect(namespaceAliases).toContain("ns.retainedB");
      expect(namespaceAliases).not.toContain("ns.ambiguousAlias");
      expect(namespace.limits.some(({ kind, detail }) => kind === "not-collected" && detail.includes("ambiguous star export")))
        .toBe(true);
      expect(pkg.sites({ kind: "package-entry", text: "./namespace-over-star-over-named.ts" })
        .targets({ kind: "exposes" }).expect(2).ok).toBe(false);

      const winner = entry("./winner.ts");
      expect(winner.items.map(({ name }) => name).sort()).toEqual(["duplicate", "fromA", "fromB"]);
      expect(aliasesFor("./winner").find(({ name }) => name === "ambiguousAlias")?.filePath).toBe("src/winner.ts");
      expect(facts.declarations.find(({ name, aliases }) => name === "duplicate"
        && aliases.some(({ subpath }) => subpath === "./winner"))?.filePath).toBe("src/a.ts");
      expect(winner.limits.some(({ kind }) => kind === "not-collected")).toBe(false);
      expect(pkg.sites({ kind: "package-entry", text: "./winner.ts" }).targets({ kind: "exposes" }).expect(3).ok).toBe(true);

      const clean = entry("./clean.ts");
      expect(clean.items.map(({ name }) => name)).toEqual(["duplicate", "fromA"]);
      expect(clean.limits.some(({ kind }) => kind === "not-collected")).toBe(false);
      expect(pkg.sites({ kind: "package-entry", text: "./clean.ts" }).targets({ kind: "exposes" }).expect(2).ok).toBe(true);

      const defaultBarrier = entry("./star-over-default-named.ts");
      expect(defaultBarrier.items).toEqual([]);
      expect(defaultBarrier.limits.some(({ kind, detail }) => kind === "not-collected" && detail.includes("ambiguous star export default")))
        .toBe(false);
      expect(pkg.sites({ kind: "package-entry", text: "./star-over-default-named.ts" }).targets({ kind: "exposes" }).expect(0).ok)
        .toBe(true);

      const mixedMissing = entry("./mixed-missing-star.ts");
      expect(mixedMissing.items.map(({ name }) => name).sort()).toEqual(["fromA", "fromB"]);
      expect(mixedMissing.items.map(({ name }) => name)).not.toContain("duplicate");
      expect(mixedMissing.limits.some(({ kind, detail }) => kind === "not-collected" && detail.includes("ambiguous star export")))
        .toBe(true);
      expect(mixedMissing.limits.some(({ kind, detail }) => kind === "not-collected" && detail.includes("missing")))
        .toBe(true);
      expect(pkg.sites({ kind: "package-entry", text: "./mixed-missing-star.ts" }).targets({ kind: "exposes" }).expect(2).ok)
        .toBe(false);
    });
  });

  it("applies sibling star shadowing before attributing export loss on a shadowed namespace", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ name: "ns-shadow", exports: { ".": "./src/index.ts" } }),
      "src/index.ts": "export * from './shadow'; export * from './middle';",
      "src/shadow.ts": "export const helpers = 1;",
      "src/middle.ts": "export * as helpers from './helpers';",
      "src/helpers.ts": "export { Missing } from './source';",
      "src/source.ts": "export {};",
    }, (context) => {
      const [facts] = createPackageSurfaceQuery({ authoredRoot: "." }).collect(context);
      expect(facts.entries[0]?.incomplete ?? []).not.toContain("helpers.Missing resolves to no declaration");
    });

    withArchitectureFixture({
      "package.json": JSON.stringify({ name: "ns-unshadowed", exports: { ".": "./src/index.ts" } }),
      "src/index.ts": "export * from './middle';",
      "src/middle.ts": "export * as helpers from './helpers';",
      "src/helpers.ts": "export { Missing } from './source';",
      "src/source.ts": "export {};",
    }, (context) => {
      const [facts] = createPackageSurfaceQuery({ authoredRoot: "." }).collect(context);
      expect(facts.entries[0]?.incomplete).toContain("helpers.Missing resolves to no declaration");
    });
  });

  it("admits captured declaration files for wildcard exports while preserving pattern entry state", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({
        name: "pkg",
        exports: {
          ".": "./dist/index.d.ts",
          "./*": { types: "./dist/*.d.ts", default: "./src/*.ts" },
          "./mts/*": "./dist/*.d.mts",
          "./cts/*": "./dist/*.d.cts",
        },
      }),
      "dist/index.d.ts": "export declare function rootApi(): number;",
      "dist/alpha.d.ts": "export declare function alpha(): number;",
      "dist/beta.d.mts": "export declare function beta(): number;",
      "dist/gamma.d.cts": "export declare function gamma(): number;",
      "src/alpha.ts": "export function alpha(): number { return 1; }",
    }, (context) => {
      expect(packageSupportSources({ authoredRoot: "." }, context.files)).toEqual([
        "dist/alpha.d.ts",
        "dist/beta.d.mts",
        "dist/gamma.d.cts",
        "dist/index.d.ts",
      ]);
      const extension = packageSurfaceExtension({ authoredRoot: "." });
      const engine = openEngine(context.files, {
        providers: [typescript({ extensions: [extension], tsconfig: "tsconfig.json" })],
        cache: false,
      });
      const [facts] = engine.facts(packageSurfaceFactsKey);
      expect(facts?.entries.find(({ subpath }) => subpath === ".")).toMatchObject({
        module: "dist/index.d.ts",
        state: "resolved",
      });
      expect(facts?.entries.filter(({ subpath }) => subpath === "./*").map(({ state }) => state)).toEqual(["pattern", "pattern"]);
      expect(facts?.declarations.map(({ name }) => name)).toEqual(["rootApi"]);
    });
  });
});
