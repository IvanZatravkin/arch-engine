import { describe, expect, it } from "@jest/globals";

import { collectArchitectureFacts } from "../core";
import { defineFactKey, sourceTreeQuery, type FactQuery } from "../querying";
import { createSnapshot } from "../snapshot";
import { withArchitectureFixture } from "../testing";

import { queryModel } from "./index";

describe("queryModel", () => {
  const sources = { "src/a.ts": "export function a() { return 1; }", "src/b.ts": "import { a } from \"./a\"; export function b() { return a(); }" };
  const config = {
    layers: [], moduleKind: () => "production" as const, queries: [sourceTreeQuery], rules: [() => []],
    sourceGlobs: ["src/**/*.ts"], sourceRoots: ["src"], tsConfigFilePath: "tsconfig.json",
  };

  it("answers from the facts a rule already holds, and says what its config did not collect", () => {
    withArchitectureFixture(sources, ({ rootDirectory }) => {
      const without = queryModel(collectArchitectureFacts(rootDirectory, config));
      expect(without.query().files("src/b.ts").imports().all().items.map(({ location }) => location.file)).toEqual(["src/a.ts"]);
      expect(without.query().sites({ kind: "call" }).all().limits.some(({ kind }) => kind === "not-collected")).toBe(true);
      const withCalls = queryModel(collectArchitectureFacts(rootDirectory, { ...config, includeEndPositions: true, includeSymbolRelations: true }));
      expect(withCalls.query().files("src/b.ts").sites({ kind: "call", target: { name: "a" } }).one().text).toBe("a");
    });
  });

  it("leaves the source families uncollected when the catalog has no source tree", () => {
    const customKey = defineFactKey<readonly string[]>("repository-only");
    const query: FactQuery<readonly string[]> = { key: customKey, collect: () => [["README.md"]] };
    withArchitectureFixture(sources, ({ rootDirectory }) => {
      const model = collectArchitectureFacts(rootDirectory, { ...config, queries: [query] });
      const result = queryModel(model).query().files("src/**").declarations().expect(0);
      expect(result.ok).toBe(false);
      expect(result.limits.some(({ kind }) => kind === "not-collected")).toBe(true);
    });
  });

  it("keeps broad model queries uncertain when one configured source was not captured", () => {
    const partial = createSnapshot({
      files: {
        "src/a.ts": "export const observed = 1;",
        "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022" }, include: ["src/**/*.ts"] }),
      },
      label: "partial model", source: "memory", uncaptured: [{ kind: "file", path: "src/b.ts", reason: "too-large" }],
    });
    const model = collectArchitectureFacts(partial, config);
    const query = queryModel(model).query().declarations();
    expect(query.all().items.map(({ name }) => name)).toEqual(["observed"]);
    expect(() => query.one()).toThrow(/src\/b\.ts was not captured/u);
    const reverse = queryModel(model).query().files("src/a.ts").importedBy().expect(0);
    expect([reverse.count, reverse.ok, reverse.limits.map(({ location }) => location?.file)]).toEqual([0, false, ["src/b.ts"]]);
  });

  it("ignores uncaptured files outside the supplied config selection", () => {
    const partial = createSnapshot({
      files: {
        "src/a.ts": "export const observed = 1;",
        "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022" }, include: ["src/**/*.ts"] }),
      },
      label: "narrow model", source: "memory", uncaptured: [
        { kind: "file", path: "src/b.ts", reason: "too-large" },
        { kind: "file", path: "src/ignored/c.ts", reason: "too-large" },
      ],
    });
    const narrow = queryModel(collectArchitectureFacts(partial, { ...config, sourceGlobs: ["src/a.ts"] }));
    const filesQuery = narrow.query().files("src/**").expect(1);
    expect([filesQuery.count, filesQuery.ok, filesQuery.limits]).toEqual([1, true, []]);
    expect(narrow.query().declarations().one().name).toBe("observed");

    const excluded = queryModel(collectArchitectureFacts(createSnapshot({
      files: {
        "src/a.ts": "export const observed = 1;",
        "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022" }, include: ["src/**/*.ts"] }),
      },
      label: "excluded model", source: "memory", uncaptured: [{ kind: "file", path: "src/ignored/c.ts", reason: "too-large" }],
    }), { ...config, excludedDirectories: ["src/ignored"], sourceGlobs: ["src/**/*.ts"] }));
    const excludedFiles = excluded.query().files("src/**").expect(1);
    expect([excludedFiles.count, excludedFiles.ok, excludedFiles.limits]).toEqual([1, true, []]);
  });
});
