import { describe, expect, it } from "@jest/globals";

import type { FactCatalog } from "../querying";
import { snapshotFromFiles } from "../snapshot";

import { openEngine, parseQuery, QueryError, typescript, type EngineProvider } from "./index";

const extensionFixture = () => {
  const provider: EngineProvider = {
    name: "typescript",
    sources: () => ["src/a.ts"],
    collect(files) {
      const catalog: FactCatalog = { has: () => false, provenance: files.provenance, read: () => [] };
      const location = { column: 1, file: "src/a.ts", line: 1 };
      const entity = (id: string, kind: "module" | "declaration" | "extension", subkind: string, name?: string) => ({
        certainty: "compiler" as const, id, kind, location, ...(name === undefined ? {} : { name }), provider: "typescript", subkind,
      });
      const module = entity("module", "module", "production");
      const declaration = entity("declaration", "declaration", "function", "host");
      const first = entity("ext:a", "extension", "archlens.execution.context", "first");
      const second = entity("ext:b", "extension", "archlens.execution.operation", "second");
      const relation = (from: string, to: string, kind: "contains" | "extension-link", role?: string) => ({
        certainty: "compiler" as const, from, kind, location, provider: "typescript", resolved: true, to,
        ...(role === undefined ? {} : { attrs: { role } }),
      });
      return {
        catalog,
        output: {
          collected: new Set(["module", "declaration", "extension", "relation:extension-link"]),
          entities: [module, declaration, first, second], limits: [], provider: "typescript",
          relations: [
            relation(module.id, declaration.id, "contains"),
            relation(declaration.id, first.id, "contains"),
            relation(declaration.id, second.id, "contains"),
            relation(first.id, second.id, "extension-link", "execution-context"),
            relation(first.id, second.id, "extension-link", "gate-guard"),
          ],
          universe: ["src/a.ts"],
        },
      };
    },
  };
  return openEngine(snapshotFromFiles({ "src/a.ts": "export function host() {}" }), { cache: false, providers: [provider] });
};

const callerParseErrorFixture = (withLimitFamilies: boolean) => {
  const provider: EngineProvider = {
    name: "typescript",
    sources: () => ["src/callee.ts", "src/caller.ts"],
    collect(files) {
      const catalog: FactCatalog = { has: () => false, provenance: files.provenance, read: () => [] };
      const calleeLoc = { column: 1, file: "src/callee.ts", line: 1 };
      const callee = { certainty: "compiler" as const, id: "mod:callee", kind: "module" as const, location: calleeLoc, provider: "typescript", subkind: "production" };
      const target = { certainty: "compiler" as const, id: "decl:target", kind: "declaration" as const, location: calleeLoc, name: "target", provider: "typescript", subkind: "function" };
      const caller = { certainty: "compiler" as const, id: "mod:caller", kind: "module" as const, location: { column: 1, file: "src/caller.ts", line: 1 }, provider: "typescript", subkind: "production" };
      const parseLimit = { detail: "syntax error in src/caller.ts", kind: "parse-error" as const, location: { file: "src/caller.ts" }, provider: "typescript" };
      return {
        catalog,
        output: {
          collected: new Set(["module", "declaration", "imports", "relation:calls"]),
          entities: [callee, target, caller],
          ...(withLimitFamilies ? { limitFamilies: new Map([[parseLimit, ["imports"]]]) } : {}),
          limits: [parseLimit],
          provider: "typescript",
          relations: [{ certainty: "compiler" as const, from: callee.id, kind: "contains" as const, location: calleeLoc, provider: "typescript", resolved: true, to: target.id }],
          universe: ["src/callee.ts", "src/caller.ts"],
        },
      };
    },
  };
  return openEngine(snapshotFromFiles({
    "src/callee.ts": "export function target() { return 1; }",
    "src/caller.ts": "export function broken( {",
  }), { cache: false, providers: [provider] });
};

describe("extension-link query roles", () => {
  it("filters forward and reverse walks across two same-endpoint roles without conflating them", () => {
    const engine = extensionFixture();
    const forwardGuard = engine.query().files("src/a.ts").declarations({ name: "host" }).extensions({ name: "first" })
      .targets({ kind: "extension-link", role: "gate-guard" });
    const forwardGuardJson = engine.fromJSON(forwardGuard.toString()).inspect();
    expect(forwardGuardJson.result.items.map(({ id }) => id)).toEqual(["ext:b"]);
    expect(forwardGuardJson.touched.relations.map(({ attrs }) => attrs?.role)).toEqual(["gate-guard"]);

    const forwardContext = engine.query().files("src/a.ts").declarations({ name: "host" }).extensions({ name: "first" })
      .targets({ kind: "extension-link", role: "execution-context" }).inspect();
    expect(forwardContext.result.items.map(({ id }) => id)).toEqual(["ext:b"]);
    expect(forwardContext.touched.relations.map(({ attrs }) => attrs?.role)).toEqual(["execution-context"]);

    const reverseGuard = engine.query().files("src/a.ts").declarations({ name: "host" }).extensions({ name: "second" })
      .sources({ kind: "extension-link", role: "gate-guard" });
    const reverseGuardJson = engine.fromJSON(reverseGuard.toString()).inspect();
    expect(reverseGuardJson.result.items.map(({ id }) => id)).toEqual(["ext:a"]);
    expect(reverseGuardJson.touched.relations.map(({ attrs }) => attrs?.role)).toEqual(["gate-guard"]);

    const reverseAll = engine.query().files("src/a.ts").declarations({ name: "host" }).extensions({ name: "second" })
      .sources({ kind: "extension-link" }).inspect();
    expect(reverseAll.touched.relations.map(({ attrs }) => attrs?.role).sort()).toEqual(["execution-context", "gate-guard"]);

    const forwardAll = engine.query().files("src/a.ts").declarations({ name: "host" }).extensions({ name: "first" })
      .targets({ kind: "extension-link" }).inspect();
    expect(forwardAll.touched.relations.map(({ attrs }) => attrs?.role).sort()).toEqual(["execution-context", "gate-guard"]);
    expect(forwardAll.result.limits.some(({ kind }) => kind === "dependency-types-off")).toBe(false);
  });

  it.each([
    [["files", "src/a.ts"], ["targets", { kind: "extension-link", role: " " }]],
    [["files", "src/a.ts"], ["sources", { kind: "extension-link", role: "" }]],
    [["files", "src/a.ts"], ["targets", { kind: "calls", role: "event" }]],
    [["files", "src/a.ts"], ["sources", { kind: "exposes", role: "event" }]],
  ])("rejects invalid role filters %j", (...steps) => {
    expect(() => parseQuery(steps)).toThrow(QueryError);
  });
});

describe("reverse completeness and fail-closed limits", () => {
  it("fails closed on reverse importedBy and sources when a caller only has unresolved-import", () => {
    const engine = openEngine(snapshotFromFiles({
      "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022" }, include: ["src/**/*.ts"] }),
      "src/callee.ts": "export function target() { return 1; }",
      "src/caller.ts": "import { target } from './missing-alias'; export function go() { return target(); }",
    }), { cache: false, providers: [typescript({ tsconfig: "tsconfig.json" })] });

    const reverseImports = engine.query().files("src/callee.ts").importedBy();
    const expectedZero = reverseImports.expect(0);
    expect([expectedZero.count, expectedZero.ok]).toEqual([0, false]);
    expect(expectedZero.limits.some(({ kind }) => kind === "unresolved-import")).toBe(true);
    expect(() => reverseImports.oneResult()).toThrow(QueryError);
    try {
      reverseImports.oneResult();
    } catch (error) {
      expect((error as QueryError).code).toBe("not-collected");
    }

    const reverseSources = engine.query().files("src/callee.ts").declarations({ name: "target" }).sources();
    expect(reverseSources.expect(0).ok).toBe(false);
    expect(() => reverseSources.oneResult()).toThrow(QueryError);
  });

  it.each([false, true])("retains caller parse-error during reverse queries (limitFamilies=%s)", (withLimitFamilies) => {
    const engine = callerParseErrorFixture(withLimitFamilies);
    const reverseImports = engine.query().files("src/callee.ts").importedBy();
    const importExpect = reverseImports.expect(0);
    expect([importExpect.count, importExpect.ok]).toEqual([0, false]);
    expect(importExpect.limits.some(({ kind, location }) => kind === "parse-error" && location?.file === "src/caller.ts")).toBe(true);
    expect(() => reverseImports.oneResult()).toThrow(QueryError);

    const reverseSources = engine.query().files("src/callee.ts").declarations({ name: "target" }).sources();
    expect(reverseSources.expect(0).ok).toBe(false);
    expect(reverseSources.expect(0).limits.some(({ kind }) => kind === "parse-error")).toBe(true);
    expect(() => reverseSources.oneResult()).toThrow(QueryError);
  });

  it("retains locationless provider parse errors on touched providers", () => {
    const failingProvider: EngineProvider = {
      name: "typescript",
      sources: () => ["src/a.ts"],
      collect() { throw new Error("unexpected compiler failure"); },
    };
    const healthyProvider: EngineProvider = {
      name: "python",
      sources: () => ["src/b.py"],
      collect(files) {
        const catalog: FactCatalog = { has: () => false, provenance: files.provenance, read: () => [] };
        const mod = { certainty: "syntax" as const, id: "py:mod", kind: "module" as const, location: { column: 1, file: "src/b.py", line: 1 }, provider: "python", subkind: "production" };
        return { catalog, output: { collected: new Set(["module"]), entities: [mod], limits: [], provider: "python", relations: [], universe: ["src/b.py"] } };
      },
    };
    const engine = openEngine(snapshotFromFiles({ "src/a.ts": "export const a = 1;", "src/b.py": "x = 1" }), {
      cache: false, providers: [failingProvider, healthyProvider],
    });
    const tsExpect = engine.query().files("src/a.ts").expect(0);
    expect([tsExpect.count, tsExpect.ok]).toEqual([0, false]);
    expect(tsExpect.limits.some(({ kind, provider }) => kind === "parse-error" && provider === "typescript")).toBe(true);
    expect(() => engine.query().files("src/a.ts").oneResult()).toThrow(QueryError);

    const pyExpect = engine.query().files("src/b.py").expect(1);
    expect([pyExpect.count, pyExpect.ok, pyExpect.limits]).toEqual([1, true, []]);
  });
});
