import { describe, expect, it } from "@jest/globals";
import { openEngine, typescript } from "../../engine";
import { snapshotFromFiles } from "../../snapshot";
import { withArchitectureFixture } from "../../testing";
import { createPackageSurfaceQuery, packageSurfaceExtension, packageSurfaceFactsKey } from ".";

describe("package entries in a native session", () => {
  it("uses the same declaration-only support bytes for either authored root separator", () => {
    const snapshot = snapshotFromFiles({
      "tsconfig.json": "{}",
      "package.json": JSON.stringify({ types: "./index.d.ts" }),
      "src/main.ts": "export {};",
      "dist/types/index.d.ts": "export declare function publicApi(): void;",
    });
    const collect = (authoredRoot: string) => {
      const engine = openEngine(snapshot, {
        providers: [typescript({
          tsconfig: "tsconfig.json", globs: ["src/**/*.ts"], extensions: [packageSurfaceExtension({ authoredRoot })],
        })],
        cache: false,
      });
      return {
        facts: engine.facts(packageSurfaceFactsKey)[0],
        exposure: engine.graph.relations(["exposes"]),
      };
    };
    const forward = collect("dist/types");
    expect(forward.facts.declarations.map(({ filePath, name }) => [filePath, name])).toEqual([
      ["dist/types/index.d.ts", "publicApi"],
    ]);
    expect(forward.exposure).toHaveLength(1);
    expect(collect("dist\\types")).toStrictEqual(forward);
  });

  it("links each exposure to its original declaration across CR and Unicode separators", () => {
    const snapshot = snapshotFromFiles({
      "tsconfig.json": "{}",
      "package.json": JSON.stringify({ exports: "./index.ts" }),
      "src/index.ts": "/* header */\rexport function one() {}\u2028export function two() {}",
    });
    for (const mode of [undefined, "review"] as const) {
      const engine = openEngine(snapshot, {
        providers: [typescript({ mode, tsconfig: "tsconfig.json", extensions: [packageSurfaceExtension({ authoredRoot: "src" })] })],
        cache: false,
      });
      const declarations = engine.graph.entities("declaration");
      const exposures = engine.graph.relations(["exposes"]);
      expect(declarations).toHaveLength(2);
      expect(exposures).toHaveLength(2);
      for (const name of ["one", "two"]) {
        const matches = declarations.filter((item) => item.name === name);
        expect(matches).toHaveLength(1);
        expect(exposures.filter((item) => item.to === matches[0].id && item.attrs?.alias === name)).toHaveLength(1);
      }
    }
  });

  it("refuses to expose the surviving declaration of an incomplete checker binding", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: "./index.ts" }),
      "src/index.ts": "export function api() {}",
    }, (context) => {
      const session = context.session!;
      const [module] = session.moduleSymbols([session.sourceFor("src/index.ts")!]);
      const [[api]] = session.exportsOfModules([module!]);
      expect(api.name).toBe("api");
      expect(api.declarations).toHaveLength(1);
      const missing = { sourceFileId: "unavailable", index: 0, resolve: { *gen() { return undefined; } } };
      Object.defineProperty(api, "declarations", { value: [...api.declarations, missing] });
      const [fact] = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context);
      expect(session.symbolDeclarations([api])[0].map(Boolean)).toEqual([true, false]);
      expect(fact.entries[0].incomplete).toEqual(["api resolves to no declaration"]);
      expect(fact.declarations).toEqual([]);
    });
  });

  it("retains a selected JavaScript entry outside the checker program", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: "./index.js" }),
      "src/index.js": "exports.item = true;",
    }, (context) => {
      expect(context.session?.sourceFor("src/index.js")).toBeUndefined();
      const [fact] = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context);
      expect(fact.entries).toMatchObject([{ state: "javascript-only", module: "src/index.js" }]);
      expect(fact.declarations).toEqual([]);
    }, { compilerOptions: { allowJs: false } });
  });
});
