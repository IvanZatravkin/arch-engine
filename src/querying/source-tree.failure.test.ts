import { describe, expect, it } from "@jest/globals";

import { collectArchitectureFacts } from "../core";
import { openEngine, typescript } from "../engine";
import { sourceTreeQuery } from "./index";
import { snapshotFromFiles } from "../snapshot";

describe("source-tree input failures", () => {
  it("surfaces malformed root package metadata as a typed parse limit", () => {
    const engine = openEngine(snapshotFromFiles({
      "package.json": "{ invalid",
      "src/main.ts": "export const main = 1;",
      "tsconfig.json": "{}",
    }), { cache: false, providers: [typescript({ tsconfig: "tsconfig.json" })] });
    expect(engine.query().files("src/main.ts").imports().all().limits).toContainEqual(expect.objectContaining({
      detail: expect.stringContaining("JSON"), kind: "parse-error", provider: "typescript",
    }));
  });

  it("fails strict collection on malformed root package metadata without imports", () => {
    const snapshot = snapshotFromFiles({
      "package.json": "{ invalid", "src/main.ts": "export const main = 1;", "tsconfig.json": "{}",
    });
    expect(() => collectArchitectureFacts(snapshot, {
      compat: { strict: true }, layers: [], moduleKind: () => "production", queries: [sourceTreeQuery], rules: [() => []],
      sourceGlobs: ["src/**/*.ts"], sourceRoots: ["src"], tsConfigFilePath: "tsconfig.json",
    })).toThrow(SyntaxError);
  });

  it.each(["imports", "review", "default"] as const)("keeps missing type-only imports out of runtime limits in %s mode", (mode) => {
    const engine = openEngine(snapshotFromFiles({
      "tsconfig.json": "{}",
      "src/main.ts": "import type { A } from './missing'; import './runtime';",
      "src/runtime.ts": "export {};",
    }), { cache: false, providers: [typescript({ tsconfig: "tsconfig.json", ...(mode === "default" ? {} : { mode }) })] });
    const source = engine.query().files("src/main.ts");
    const missing = expect.objectContaining({ kind: "unresolved-import", typeOnly: true, detail: expect.stringContaining("./missing") });
    expect(source.imports({ typeOnly: false }).one().name).toBe("runtime.ts");
    expect(source.imports({ typeOnly: true }).expect(0)).toMatchObject({ ok: false, limits: [missing] });
    expect(source.imports().all().limits).toContainEqual(missing);
    expect(source.reachable({ typeOnly: false }).all().limits).toEqual([]);
    expect(source.reachable({ typeOnly: true }).all().limits).toContainEqual(missing);
    const target = engine.query().files("src/runtime.ts");
    expect(target.importedBy({ typeOnly: false }).one().name).toBe("main.ts");
    expect(target.importedBy({ typeOnly: true }).all().limits).toContainEqual(missing);
  });
});
