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
});
