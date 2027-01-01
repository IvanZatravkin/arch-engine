import { describe, expect, it } from "@jest/globals";

import { defineFactKey, queryingContractVersion, requireQuerySession, type ReviewSourceTree, sourceTreeFactsKey } from "../querying";
import { snapshotFromFiles } from "../snapshot";
import { QueryError } from "./errors";
import { isProviderSource, openEngine, readLimits, typescript } from "./open";

describe("TypeScript provider composition", () => {
  it("passes the collected tree, shared session, source identities and canonical syntactic diagnostic files to extensions", () => {
    const key = defineFactKey<{
      readonly sessionMatch: boolean;
      readonly hasModule: boolean;
      readonly sourcePath: string | undefined;
      readonly syntacticDiagnostics: readonly string[];
    }>("u10-typescript-context");
    const engine = openEngine(snapshotFromFiles({
      "src/a.ts": "export const value = 1;",
      "src/broken.ts": "export const broken = ;",
    }), {
      providers: [typescript({
        mode: "review",
        extensions: [{
          key,
          collect: (context) => {
            const session = requireQuerySession(context);
            const source = context.typescript?.sourceFor("src/a.ts");
            expect(queryingContractVersion).toBe(2);
            expect("project" in context).toBe(false);
            expect("compiler" in context.typescript!).toBe(false);
            expect(session.ast.isVariableStatement(source!.statements[0]!)).toBe(true);
            return [{
              sessionMatch: context.typescript?.session === session && source === session.sourceFor("src/a.ts"),
              hasModule: context.typescript?.tree.modules.some(({ filePath }) => filePath === "src/a.ts") === true,
              sourcePath: source === undefined ? undefined : context.typescript?.pathOf(source),
              syntacticDiagnostics: [...(context.typescript?.syntacticDiagnostics ?? [])],
            }];
          },
        }],
      })],
    });

    expect(engine.facts(key)).toEqual([{
      sessionMatch: true,
      hasModule: true,
      sourcePath: "src/a.ts",
      syntacticDiagnostics: ["src/broken.ts"],
    }]);
  });

  it("keeps declaration files out of primary module roots while retaining compiler support", () => {
    expect(isProviderSource("typescript", "src/index.ts")).toBe(true);
    expect(isProviderSource("typescript", "src/types.d.ts")).toBe(false);
    expect(isProviderSource("typescript", "src/types.d.mts")).toBe(false);
    expect(isProviderSource("typescript", "src/types.d.cts")).toBe(false);

    const engine = openEngine(snapshotFromFiles({
      "src/index.ts": "import type { MtsType } from './types.mjs'; export type Out = MtsType;",
      "src/types.d.cts": "export declare const hidden: string;",
      "src/types.d.mts": "export interface MtsType { id: string; }",
      "src/types.d.ts": "export declare const hiddenAgain: string;",
    }), { providers: [typescript({ mode: "review" })] });

    expect(engine.facts(sourceTreeFactsKey)[0]?.modules.map(({ filePath }) => filePath)).toEqual(["src/index.ts"]);
    expect(engine.facts(sourceTreeFactsKey)[0]?.unresolvedImports).toEqual([]);
  });

  it("keeps excluded captured files out of facts and checker support", () => {
    const engine = openEngine(snapshotFromFiles({
      "src/a.ts": "import { hidden } from './private'; export const value = hidden;",
      "src/private.ts": "export const hidden = 1;",
    }), { providers: [typescript({ mode: "review", excludePaths: ["src/private.ts"] })] });

    expect(engine.facts(sourceTreeFactsKey)[0]?.modules.map(({ filePath }) => filePath)).toEqual(["src/a.ts"]);
    expect(engine.facts(sourceTreeFactsKey)[0]?.unresolvedImports).toEqual([
      { filePath: "src/a.ts", kind: "import", line: 1, specifier: "./private", typeOnly: false },
    ]);
  });

  it("isolates cache configuration for review population choices", () => {
    const base = typescript({ mode: "review" });

    expect(base.configKey).not.toBe(typescript({ mode: "review", excludePaths: ["src/generated"] }).configKey);
    expect(base.configKey).not.toBe(typescript({ mode: "review", globs: ["src/**/*.tsx"] }).configKey);
    expect(base.configKey).not.toBe(typescript({ tsconfig: "tsconfig.json" }).configKey);
  });

  it("propagates fatal review-mode errors instead of returning empty facts", () => {
    expect(() => openEngine(snapshotFromFiles({ "src/a.ts": "export const value = 1;" }), {
      providers: [typescript({ mode: "review", tsconfig: "missing.json" })],
    })).toThrow(/unavailable|not found/iu);

    expect(() => openEngine(snapshotFromFiles({ "src/a.ts": "export const value = 1;" }), {
      providers: [typescript({
        mode: "review",
        extensions: [{
          key: defineFactKey<string>("u10-fatal-extension"),
          collect: () => { throw new Error("simulated review crash"); },
        }],
      })],
    })).toThrow("simulated review crash");
  });

  it("preserves watch and structured inputErrors file membership", () => {
    const observed: number[] = [];
    const engine = openEngine(snapshotFromFiles({
      "package.json": "{broken",
      "src/a.ts": "export const value = 1;",
    }), { providers: [typescript({ mode: "review" })] });

    const watched = engine.watch((evaluation) => observed.push(evaluation.items.length));
    expect(watched.query().files("src/a.ts").declarations({ name: "value" }).expect(1).ok).toBe(true);
    expect(observed).toEqual([1]);
    expect(engine.facts(sourceTreeFactsKey)[0]?.inputErrors?.map(({ filePath }) => filePath)).toEqual(["package.json"]);
    expect(readLimits(watched, "typescript").some(({ kind, location }) => kind === "parse-error" && location?.file === "package.json")).toBe(true);
  });

  it("exposes a copy of provider-scoped limits after standard collection fails", () => {
    const engine = openEngine(snapshotFromFiles({}), { providers: [typescript({ tsconfig: "missing.json" })] });
    const limits = readLimits(engine, "typescript");

    expect(limits).toHaveLength(1);
    expect(limits[0]?.kind).toBe("parse-error");
    expect(engine.facts(sourceTreeFactsKey)).toEqual([]);
    expect(readLimits(engine, "rust")).toEqual([]);
    expect(readLimits(engine)).toEqual(limits);
  });

  it("fails closed in review and standard modes on syntactically malformed tsconfig.json", () => {
    const malformed = snapshotFromFiles({
      "tsconfig.json": "{\n  \"compilerOptions\": {\n    \"strict\": true\n    \"module\": \"NodeNext\"\n  }\n}",
      "src/a.ts": "export const value = 1;",
    });

    const reviewEngine = openEngine(malformed, { cache: false, providers: [typescript({ mode: "review" })] });
    const reviewTree: ReviewSourceTree | undefined = reviewEngine.facts(sourceTreeFactsKey)[0];
    expect(reviewTree?.typescriptEvidence?.diagnostics.length).toBeGreaterThan(0);
    expect(readLimits(reviewEngine, "typescript")).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "parse-error", location: { file: "tsconfig.json" }, provider: "typescript" }),
    ]));

    const declExpect = reviewEngine.query().files("src/a.ts").declarations({ name: "value" }).expect(1);
    expect(declExpect.ok).toBe(false);
    expect(declExpect.limits).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "parse-error", location: { file: "tsconfig.json" }, provider: "typescript" }),
    ]));
    expect(reviewEngine.query().files("src/a.ts").imports().expect(0).ok).toBe(false);
    expect(() => reviewEngine.query().files("src/a.ts").declarations({ name: "value" }).oneResult()).toThrow(QueryError);

    const standardEngine = openEngine(malformed, { cache: false, providers: [typescript({ tsconfig: "tsconfig.json" })] });
    expect(readLimits(standardEngine, "typescript")).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "parse-error", provider: "typescript" }),
    ]));
    const standardExpect = standardEngine.query().files("src/a.ts").declarations({ name: "value" }).expect(0);
    expect(standardExpect.ok).toBe(false);
    expect(standardExpect.limits).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "parse-error", provider: "typescript" }),
    ]));
    expect(() => standardEngine.query().files("src/a.ts").declarations({ name: "value" }).oneResult()).toThrow(QueryError);
  });

  it("keeps TS18003 no-inputs and TS5083 uncaptured extends out of parse-error limits in review mode", () => {
    const uncapturedExtends = snapshotFromFiles({
      "tsconfig.json": JSON.stringify({ extends: "/outside/base.json", include: [] }),
      "src/a.ts": "export const value = 1;",
    });
    const engine = openEngine(uncapturedExtends, { cache: false, providers: [typescript({ mode: "review" })] });

    const uncapturedTree: ReviewSourceTree | undefined = engine.facts(sourceTreeFactsKey)[0];
    expect(uncapturedTree?.typescriptEvidence?.diagnostics)
      .toContain("TS5083: Cannot read file '/outside/base.json'.");
    expect(readLimits(engine, "typescript")).toEqual([]);
    const result = engine.query().files("src/a.ts").declarations({ name: "value" }).expect(1);
    expect([result.ok, result.limits]).toEqual([true, []]);
  });
});
