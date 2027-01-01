import { describe, expect, it } from "@jest/globals";
import { isCallExpression, type Node } from "typescript7/ast";

import { createSnapshot, SnapshotFileSystem, snapshotFromFiles } from "../snapshot";
import { withTs7Host, type Ts7Host, type Ts7HostInput } from "./ts7-host";
import { candidateImports } from "./ts7-resolution-plan";

const openInput = (contents: Record<string, string>, ...roots: string[]): Ts7HostInput => ({
  files: new SnapshotFileSystem(snapshotFromFiles(contents)),
  sourceModules: roots.map((filePath) => ({ filePath, kind: "production" })),
  tsconfig: contents["tsconfig.json"] === undefined ? undefined : "tsconfig.json",
  supportPaths: [], declarationPaths: [], review: true,
});

const importTargets = (host: Ts7Host, file: string) => host.sources.get(file)!.imports.map(host.resolutionOf);

const callTarget = (host: Ts7Host, file: string) => {
  const source = host.sources.get(file)!;
  const call = (node: Node): Node | undefined => isCallExpression(node) ? node : node.forEachChild(call);
  const signature = host.checker.getResolvedSignature(call(source)!);
  expect(host.checker.isUnknownSignature(signature)).toBe(false);
  const declaration = signature.declaration!.resolve()!;
  const owner = declaration.getSourceFile();
  return { file: owner.fileName, line: owner.getLineAndCharacterOfPosition(declaration.getStart()).line + 1 };
};

describe("captured TypeScript 7 host", () => {
  it("binds a workspace export through its member config in the program and the graph", () => {
    const main = "apps/campaign-authoring/src/cli/campaigns.ts";
    const target = "campaigns/forge-mark/campaign.ts";
    const input = openInput({
      "package.json": JSON.stringify({ workspaces: ["campaigns/*"] }),
      "tsconfig.base.json": JSON.stringify({ compilerOptions: { strict: true } }),
      "campaigns/forge-mark/package.json": JSON.stringify({
        name: "@story-engine/forge-mark",
        exports: { ".": { types: "./.build/campaign.d.ts", default: "./.build/campaign.js" } },
      }),
      "campaigns/forge-mark/tsconfig.json": JSON.stringify({
        extends: "../../tsconfig.base.json", compilerOptions: { rootDir: ".", outDir: ".build" },
      }),
      [target]: "\n".repeat(68) + "export function selectScene(id: string) { return id; }",
      [main]: "import * as forge from '@story-engine/forge-mark';\n" + "\n".repeat(18) + "forge.selectScene('intro');",
    }, main);
    withTs7Host(input, (host) => {
      expect(importTargets(host, main)).toEqual([{ state: "internal", file: target }]);
      expect(callTarget(host, main)).toEqual({ file: input.files.absolute(target), line: 69 });
      expect(host.resolutionLimits).toEqual([]);
    });
  });

  it("keeps import and require bindings separate in the same directory and remaps private imports", () => {
    const input = openInput({
      "tsconfig.json": JSON.stringify({ compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext" } }),
      "pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n",
      "packages/ui/package.json": JSON.stringify({
        name: "ui",
        exports: { ".": { import: "./out/esm.mjs", require: "./out/cjs.cjs" } },
        imports: { "#internal": "./out/esm.mjs" },
      }),
      "packages/ui/tsconfig.json": JSON.stringify({ compilerOptions: { rootDir: "./src", outDir: "./out" } }),
      "packages/ui/src/esm.mts": "export function run() { return 1; }",
      "packages/ui/src/cjs.cts": "export function run() { return 2; }",
      "packages/ui/src/local.mts": "import { run } from '#internal'; run();",
      "app.mts": "import { run } from 'ui'; run();",
      "app.cts": "import ui = require('ui'); ui.run();",
    }, "app.mts", "app.cts", "packages/ui/src/local.mts");
    withTs7Host(input, (host) => {
      for (const [file, target] of [["app.mts", "esm.mts"], ["app.cts", "cjs.cts"], ["packages/ui/src/local.mts", "esm.mts"]]) {
        const relative = `packages/ui/src/${target}`;
        expect(importTargets(host, file)).toEqual([{ state: "internal", file: relative }]);
        expect(callTarget(host, file).file).toBe(input.files.absolute(relative));
      }
    });
  });

  it("uses the inherited baseUrl and paths origin and gives native mappings priority over workspace names", () => {
    const input = openInput({
      "tsconfig.json": JSON.stringify({ extends: "./config/base.json" }),
      "config/base.json": JSON.stringify({ compilerOptions: { baseUrl: "../lib", paths: { math: ["calc"] } } }),
      "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
      "packages/math/package.json": JSON.stringify({ name: "math", exports: "./other.ts" }),
      "packages/math/other.ts": "export const value = 2;",
      "lib/calc.ts": "export function calc() { return 1; }",
      "src/app.ts": "import { calc } from 'calc'; import 'math'; calc();",
    }, "src/app.ts");
    withTs7Host(input, (host) => {
      expect(host.baseUrlCompatibility).toBe("typescript-5.9");
      expect(importTargets(host, "src/app.ts").map(({ file }) => file)).toEqual(["lib/calc.ts", "lib/calc.ts"]);
      expect(callTarget(host, "src/app.ts").file).toBe(input.files.absolute("lib/calc.ts"));
    });
  });

  it("scans escaped, private, resource and template candidates in captured support sources", () => {
    const candidates = candidateImports(new Map([
      ["/src/app.ts", "type X = import('sh\\u0061red').X; import('#private'); require('./data.json?raw');"],
      ["/src/support.tsx", "const later = () => import(/* module */ `lazy`); export type { Y } from 'types';"],
    ]));
    expect(candidates.get("/src")).toEqual(new Set(["shared", "#private", "./data.json?raw", "lazy", "types"]));
  });

  it("plans workspace imports on sources loaded transitively through support roots", () => {
    const input = openInput({
      "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
      "packages/ui/package.json": JSON.stringify({ name: "ui", exports: "./index.ts" }),
      "packages/ui/index.ts": "export function run() { return 1; }",
      "app.ts": "export {};",
      "support.ts": "export * from './nested/use';",
      "nested/use.ts": "import { run } from '\\u0075i'; run();",
    }, "app.ts");
    withTs7Host({ ...input, supportPaths: ["support.ts"] }, (host) => {
      expect(importTargets(host, "nested/use.ts")).toEqual([{ state: "internal", file: "packages/ui/index.ts" }]);
      expect(callTarget(host, "nested/use.ts").file).toBe(input.files.absolute("packages/ui/index.ts"));
      expect(host.resolutionLimits).toEqual([]);
    });
  });

  it("preserves equal-prefix pattern order and a failed match ahead of baseUrl", () => {
    const input = openInput({
      "tsconfig.json": JSON.stringify({ extends: "./config/base.json" }),
      "config/base.json": JSON.stringify({ compilerOptions: {
        baseUrl: "../src", paths: { "*/feature": ["mapped/*"], "*/missing": ["absent/*"], "*": ["wild/*"] },
      } }),
      "src/mapped/ui.ts": "export function run() { return 1; }",
      "src/wild/ui/feature.ts": "export function run() { return 2; }",
      "src/ui/missing.ts": "export {};",
      "app.ts": "import { run } from 'ui/feature'; import 'ui/missing'; run();",
    }, "app.ts");
    withTs7Host(input, (host) => {
      expect(importTargets(host, "app.ts")).toMatchObject([
        { state: "internal", file: "src/mapped/ui.ts" },
        { state: "local-missing", candidates: ["src/absent/ui"], reason: "tsconfig paths: */missing" },
      ]);
      expect(callTarget(host, "app.ts").file).toBe(input.files.absolute("src/mapped/ui.ts"));
    });
  });

  it("reports ambiguous members and respects an exports stop even when the private source is captured", () => {
    const input = openInput({
      "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
      "packages/b/package.json": JSON.stringify({ name: "duplicate", main: "./index.ts" }),
      "packages/b/index.ts": "export {};",
      "packages/a/package.json": JSON.stringify({ name: "duplicate", main: "./index.ts" }),
      "packages/a/index.ts": "export {};",
      "packages/closed/package.json": JSON.stringify({ name: "closed", exports: { ".": "./index.ts" } }),
      "packages/closed/private.ts": "export {};",
      "app.ts": "import 'duplicate'; import 'closed/private';",
    }, "app.ts");
    withTs7Host(input, (host) => {
      expect(importTargets(host, "app.ts")).toMatchObject([
        { state: "local-missing", reason: "ambiguous workspace package duplicate", candidates: ["packages/a", "packages/b"] },
        { state: "local-missing", candidates: ["packages/closed"] },
      ]);
      expect(host.resolutionLimits).toContainEqual({ file: "app.ts", detail: "ambiguous workspace package duplicate" });
      expect([...host.sources.keys()]).toEqual(["app.ts"]);
    });
  });

  it.each([false, true])("keeps omitted files, explicit support failures and unavailable packages distinct (installed=%s)", (installed) => {
    const denied = (): never => { throw new Error("The installed dependency view must not be read by the captured program."); };
    const snapshot = createSnapshot({
      label: "closed inputs", source: "memory",
      files: {
        "app.ts": "import './skipped'; import 'outside'; import './data.json?raw';",
        "data.json": "{}", "ambient.d.ts": "declare const ambient: string;", "support.ts": "export {};",
      },
      uncaptured: [{ path: "skipped.ts", kind: "file", reason: "too-large" }],
    });
    const consulted = new Set<string>();
    const check = <T,>(file: string, result: T): T => {
      if (!file.split("/").includes("node_modules")) throw new Error(`Unapproved dependency read: ${file}`);
      consulted.add(file);
      return result;
    };
    const files = installed ? new SnapshotFileSystem(snapshot, {
      fileExists: (file) => check(file, false), directoryExists: (file) => check(file, false),
      readDirectory: (file) => check(file, []), readFile: (file) => check(file, undefined), realpath: (file) => check(file, file),
    }) : Object.assign(new SnapshotFileSystem(snapshot), {
      fileExists: denied, directoryExists: denied, readDirectory: denied, readFile: denied, realpath: denied,
    });
    withTs7Host({
      ...openInput({}, "app.ts"), files, supportPaths: ["absent.ts", "support.ts"], declarationPaths: ["ambient.d.ts"],
    }, (host) => {
      expect(host.supportFailures).toEqual([{ file: "absent.ts", detail: "the captured source is unavailable" }]);
      expect(host.sources.has("ambient.d.ts")).toBe(true);
      expect(host.sources.has("support.ts")).toBe(true);
      expect(importTargets(host, "app.ts")).toMatchObject([
        { state: "uncaptured", file: "skipped.ts" }, { state: "unclassified" }, { state: "internal", file: "data.json" },
      ]);
      if (installed) {
        expect(consulted.size).toBeGreaterThan(0);
        expect(host.resolutionLimits).toContainEqual({ file: "app.ts", detail: expect.stringContaining("'outside'") });
      } else {
        expect(host.resolutionLimits).toEqual([]);
      }
    });
  });

  it("recognizes pinned declarations and closes the API when a consumer throws", () => {
    const input = openInput({ "app.ts": "export const value = Object.keys({});" }, "app.ts");
    let after: () => unknown = () => undefined;
    expect(() => withTs7Host(input, (host) => {
      const target = callTarget(host, "app.ts");
      expect(host.isLibrary(host.program.getSourceFile(target.file)!)).toBe(true);
      expect(host.isLibrary(host.sources.get("app.ts")!)).toBe(false);
      after = () => host.program.getSourceFileNames();
      throw new Error("stop collecting");
    })).toThrow("stop collecting");
    expect(after).toThrow();
  });
});
