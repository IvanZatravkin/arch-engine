import { describe, expect, it } from "@jest/globals";

import { openEngine, typescript } from "../../engine";
import { withArchitectureFixture } from "../../testing";
import { createPackageSurfaceQuery, packageSurfaceExtension, packageSurfaceFactsKey } from "./index";

describe("package entry classification", () => {
  it("tries unfamiliar extensions and merges a mapped implicit index with types", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ browser: "./bundle.min", types: "./index.d.ts" }),
      "src/index.ts": "export interface Current {}",
    }, (context) => {
      const [facts] = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context);
      expect(facts.entries.map(({ field, module, state, subpath, target }) => ({ field, module, state, subpath, target }))).toEqual([
        { field: "browser", module: undefined, state: "missing", subpath: ".", target: "./bundle.min" },
        { field: "types, index", module: "src/index.ts", state: "resolved", subpath: ".", target: "./index.d.ts, index.js" },
      ]);
    });
  });

  it("retains malformed typesVersions values as unknown entries", () => {
    withArchitectureFixture({ "package.json": JSON.stringify({ typesVersions: { "*": 7 } }) }, (context) => {
      expect(createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context)[0]?.entries).toEqual([
        expect.objectContaining({ conditionPath: ["*"], field: "typesVersions", state: "unknown" }),
      ]);
    });
    withArchitectureFixture({ "package.json": JSON.stringify({ typesVersions: 7 }) }, (context) => {
      expect(createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context)[0]?.entries).toEqual([
        expect.objectContaining({ conditionPath: [], field: "typesVersions", state: "unknown" }),
      ]);
    });
  });

  it("does not invent a declaration alias for a wildcard subpath with a fixed target", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ typesVersions: { "*": { "./v3/*": ["./types/v3/item.d.ts"] } } }),
      "types/v3/item.d.ts": "export interface Patterned {}",
    }, (context) => {
      const [facts] = createPackageSurfaceQuery({ authoredRoot: "." }).collect(context);
      expect(facts.entries).toEqual([
        expect.objectContaining({ field: "typesVersions", module: undefined, state: "pattern", subpath: "./v3/*" }),
      ]);
      expect(facts.declarations).toEqual([]);
    });
  });

  it("keeps wildcard typesVersions targets in pattern state and turns malformed root manifests into typed limits", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ name: "tv-pkg", typesVersions: { "*": { "v3/*": ["./types/v3/*.d.ts"] } } }),
      "types/v3/item.d.ts": "export interface WildcardVersioned {}",
    }, (context) => {
      const [facts] = createPackageSurfaceQuery({ authoredRoot: "." }).collect(context);
      expect(facts.entries).toEqual([
        expect.objectContaining({ field: "typesVersions", module: undefined, state: "pattern", subpath: "./v3/*" }),
      ]);
      expect(facts.declarations).toEqual([]);
    });

    withArchitectureFixture({
      "package.json": "{malformed",
      "src/index.ts": "export const value = 1;",
    }, (context) => {
      const extension = packageSurfaceExtension({ authoredRoot: "src" });
      const engine = openEngine(context.files, { providers: [typescript({ extensions: [extension], tsconfig: "tsconfig.json" })], cache: false });
      const result = engine.query().packages({ kind: "npm-package" }).expect(0);
      expect(result.ok).toBe(false);
      expect(result.limits).toEqual(expect.arrayContaining([
        expect.objectContaining({ detail: "Package manifest package.json is invalid", kind: "not-collected" }),
      ]));
    });
  });

  it("merges implicit index with module-only fields and registers its declaration support", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ module: "./index.js", types: "./types.d.ts" }),
      "index.d.ts": "export interface RootIndex {}",
      "types.d.ts": "export interface ExplicitTypes {}",
    }, (context) => {
      const engine = openEngine(context.files, {
        providers: [typescript({ extensions: [packageSurfaceExtension({ authoredRoot: "." })], tsconfig: "tsconfig.json" })],
        cache: false,
      });
      const [facts] = engine.facts(packageSurfaceFactsKey);
      expect(facts?.entries.map(({ field, module }) => [field, module])).toEqual([
        ["module, index", "index.d.ts"], ["types", "types.d.ts"],
      ]);
      expect(facts?.declarations.map(({ name }) => name)).toContain("RootIndex");
    });
  });
});
