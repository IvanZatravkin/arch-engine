import { describe, expect, it, jest } from "@jest/globals";
import * as ast from "typescript7/ast";
import { API, ModuleKind, ModuleResolutionKind } from "typescript7/sync";

import { openEngine, readLimits, typescript } from "../engine/open";
import { snapshotFromFiles, SnapshotFileSystem } from "../snapshot";
import { resolveConsumerTarget } from "./source-resolution";
import { hostForSession, withQuerySession } from "./ts7-session";

const input = (files: SnapshotFileSystem, ...roots: string[]) => ({
  files, sourceModules: roots.map((filePath) => ({ filePath, kind: "production" as const })),
  compilerOptions: { module: ModuleKind.NodeNext, moduleResolution: ModuleResolutionKind.NodeNext, strict: true },
  review: false, supportPaths: [], declarationPaths: [],
});

describe("workspace module resolution", () => {
  it("unifies checker and site resolution with conditions, mode, package imports/exports, and output remap", () => {
    const snapshot = snapshotFromFiles({
      "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
      "packages/ui/package.json": JSON.stringify({
        name: "@fixture/ui",
        exports: { ".": { import: "./out/esm.mjs", require: "./out/cjs.cjs" } },
        imports: { "#internal": { import: "./out/esm.mjs", require: "./out/cjs.cjs" } },
      }),
      "packages/ui/tsconfig.json": JSON.stringify({
        compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext", rootDir: "./src", outDir: "./out" },
      }),
      "packages/ui/src/esm.mts": "export const branch = \"esm\";",
      "packages/ui/src/cjs.cts": "export const branch = \"cjs\";",
      "packages/ui/src/local.mts": "import { branch } from \"#internal\"; export const internalEsm = branch;",
      "app.mts": "import { branch } from \"@fixture/ui\"; export const esm = branch; declare module \"@fixture/ui\" { export const extra: string; }",
      "app.cts": "import Common = require(\"@fixture/ui\"); export const cjs = Common.branch;",
    });
    const files = new SnapshotFileSystem(snapshot);
    withQuerySession(input(files, "app.mts", "app.cts", "packages/ui/src/local.mts"), (session) => {
      const host = hostForSession(session);
      for (const [consumer, branch] of [
        ["app.mts", "esm"], ["app.cts", "cjs"], ["packages/ui/src/local.mts", "esm"],
      ]) {
        const expected = branch === "esm" ? "packages/ui/src/esm.mts" : "packages/ui/src/cjs.cts";
        const source = session.sourceFor(consumer)!;
        const [specifier] = source.imports.filter(ast.isStringLiteralLikeNode);
        const [symbol] = session.symbols([specifier]);
        const [declaration] = session.symbolDeclarations([symbol!])[0];
        expect(declaration?.getSourceFile().fileName).toBe(files.absolute(expected));
        const statement = source.statements.find(ast.isVariableStatement)!;
        expect(session.formatTypes([statement.declarationList.declarations[0].name])).toEqual([JSON.stringify(branch)]);
        expect(session.resolutionOf(specifier)).toEqual({ state: "internal", file: expected });
        expect(resolveConsumerTarget({ consumer, specifier, session, files })).toBe(files.absolute(expected));
      }
      expect(host.resolveFrom("app.mts", "@fixture/ui", ModuleKind.ESNext)).toEqual({
        state: "internal", file: "packages/ui/src/esm.mts",
      });
      expect(host.resolutionLimits).toEqual([]);
    });
  });

  it("rejects mismatched, missing and foreign owners without mixing repeated names", () => {
    const files = new SnapshotFileSystem(snapshotFromFiles({
      "src/app.ts": "import './first'; import './second'; import './first'; './first';",
      "src/other.ts": "import './first';",
      "src/first.ts": "export {};",
      "src/second.ts": "export {};",
    }));
    const roots = input(files, "src/app.ts", "src/other.ts");
    const expired = withQuerySession(roots, (session) =>
      session.sourceFor("src/app.ts")!.imports.filter(ast.isStringLiteralLikeNode)[0]);
    withQuerySession(roots, (session) => {
      const consumer = "src/app.ts";
      const literals = session.sourceFor(consumer)!.imports.filter(ast.isStringLiteralLikeNode);
      const request = { files, session, consumer, specifier: literals[0] };
      expect(literals.map((specifier) => resolveConsumerTarget({ ...request, specifier }))).toEqual([
        files.absolute("src/first.ts"), files.absolute("src/second.ts"), files.absolute("src/first.ts"),
      ]);
      const last = session.sourceFor(consumer)!.statements.at(-1)!;
      if (!ast.isExpressionStatement(last) || !ast.isStringLiteral(last.expression)) throw new Error("Expected a string expression.");
      const unrelated = last.expression;
      expect(() => resolveConsumerTarget({ ...request, specifier: unrelated })).toThrow(/module usage/);
      expect(() => resolveConsumerTarget({ ...request, consumer: "src/other.ts" })).toThrow(/consumer/);
      expect(() => resolveConsumerTarget({ ...request, consumer: "missing.ts" })).toThrow(/consumer/);
      expect(() => resolveConsumerTarget({ ...request, specifier: expired })).toThrow(/consumer/);
      expect(() => resolveConsumerTarget({ ...request, files: new SnapshotFileSystem(files.snapshot) })).toThrow(/snapshot/);
      expect(() => resolveConsumerTarget({ ...request, specifier: undefined })).toThrow(/non-literal/);
    });
  });

  it.each(["default", "imports", "review"] as const)("refuses misaligned native answers with scoped limits in %s mode", (mode) => {
    const snapshot = snapshotFromFiles({
      "tsconfig.json": "{}",
      "src/app.ts": "import './first'; import './second';",
      "src/first.ts": "export {};",
      "src/second.ts": "export {};",
    });
    const batch = API.prototype.batch;
    let faults = 0;
    // Inject at the final native answer boundary so planning still sees both real sources.
    const spy = jest.spyOn(API.prototype, "batch").mockImplementation(function(this: API, ...requests) {
      const results = batch.apply(this, requests);
      if (results.length === 2 && results.every((item: unknown) =>
        item && typeof item === "object" && "resolvedFileName" in item)) {
        faults++;
        return mode === "imports" ? results.slice(1) : results.reverse();
      }
      return results;
    });
    try {
      const engine = openEngine(snapshot, {
        cache: false, providers: [typescript({ tsconfig: "tsconfig.json", ...(mode === "default" ? {} : { mode }) })],
      });
      expect(faults).toBe(1);
      expect(readLimits(engine, "typescript")).toContainEqual(expect.objectContaining({
        kind: "not-collected", location: { file: "src/app.ts" }, provider: "typescript", relation: "imports",
      }));
      const broken = engine.query().files("src/app.ts").imports().expect(0);
      expect([broken.count, broken.ok]).toEqual([0, false]);
      expect(engine.query().files("src/first.ts").imports().expect(0).ok).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it("preserves ambient module exclusion and feeds ambient/augmentation names through the resolver policy", () => {
    const files = new SnapshotFileSystem(snapshotFromFiles({
      "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
      "packages/ui/package.json": JSON.stringify({ name: "@fixture/ui", exports: { ".": "./src/index.ts" } }),
      "packages/ui/src/index.ts": "export const value = 1;",
      "src/ambient.d.ts": "declare module \"ambient-only\" { export const x: number; }\nimport \"ambient-only\";\nimport \"@fixture/ui\";",
    }));
    withQuerySession(input(files, "src/ambient.d.ts"), (session) => {
      const consumer = "src/ambient.d.ts";
      const host = hostForSession(session);
      const source = session.sourceFor(consumer)!;
      const specifier = source.imports.find((node): node is ast.StringLiteralLikeNode =>
        ast.isStringLiteralLikeNode(node) && node.text === "@fixture/ui")!;
      expect(resolveConsumerTarget({ session, files, consumer, specifier })).toBe(files.absolute("packages/ui/src/index.ts"));
      expect(host.resolveFrom(consumer, "ambient-only", ModuleKind.ESNext).file).toBeUndefined();
      expect(host.resolutionLimits).toEqual([]);
    });
  });

  it("leaves duplicate workspace identities unresolved, skips resource-query fallback, and supports main-entry remap", () => {
    const files = new SnapshotFileSystem(snapshotFromFiles({
      "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
      "packages/one/package.json": JSON.stringify({
        name: "shared",
        exports: { ".": { custom: "./src/custom.ts", default: "./src/index.ts" } },
      }),
      "packages/one/src/index.ts": "export const value = 1;",
      "packages/one/private.ts": "export const secret = 1;",
      "packages/one/src/custom.ts": "export const value = 2;",
      "packages/legacy/package.json": JSON.stringify({ name: "legacy", main: "./out/index.js" }),
      "packages/legacy/tsconfig.json": JSON.stringify({ compilerOptions: { rootDir: "./src", outDir: "./out" } }),
      "packages/legacy/src/index.ts": "export const legacy = 1;",
      "packages/dup1/package.json": JSON.stringify({ name: "ambiguous" }),
      "packages/dup2/package.json": JSON.stringify({ name: "ambiguous" }),
      "consumer.ts": "import \"shared\"; import \"shared?raw\"; import \"ambiguous\"; import \"legacy\"; import \"shared/private\";",
    }));
    const roots = input(files, "consumer.ts");
    withQuerySession({ ...roots, compilerOptions: { ...roots.compilerOptions, customConditions: ["custom"] } }, (session) => {
      const consumer = "consumer.ts";
      const literals = session.sourceFor(consumer)!.imports.filter(ast.isStringLiteralLikeNode);
      const resolve = (index: number) => resolveConsumerTarget({ consumer, specifier: literals[index], files, session });
      expect(resolve(0)).toBe(files.absolute("packages/one/src/custom.ts"));
      expect(resolve(1)).toBeUndefined();
      expect(() => resolve(2)).toThrow(/internal import 'ambiguous'/);
      expect(session.resolutionOf(literals[2])).toMatchObject({
        state: "local-missing", candidates: ["packages/dup1", "packages/dup2"],
      });
      expect(resolve(3)).toBe(files.absolute("packages/legacy/src/index.ts"));
      expect(() => resolve(4)).toThrow(/internal import 'shared\/private'/);
      expect(session.resolutionOf(literals[4])).toMatchObject({ state: "local-missing", candidates: ["packages/one"] });
    });
  });
});
