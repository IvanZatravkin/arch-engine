import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "@jest/globals";

import { openEngine, queryModel, typescript } from "../engine";
import { createRepositoryFileQuery, createRepositoryTreeQuery, defineFactKey, sourceTreeFactsKey, sourceTreeQuery } from "../querying";
import { snapshotFromFiles, type SnapshotInput } from "../snapshot";
import { finding } from "./index";
import { collectArchitectureFacts, runArchitecture, type ArchitectureConfig } from "./runner";

const roots: string[] = [];
const config: ArchitectureConfig = {
  layers: [], moduleKind: () => "production", queries: [sourceTreeQuery], rules: [() => []],
  sourceGlobs: ["src/**/*.ts"], sourceRoots: ["src"], tsConfigFilePath: "tsconfig.json",
};

afterEach(() => roots.splice(0).forEach((root) => fs.rmSync(root, { force: true, recursive: true })));

describe("strict capture scope", () => {
  it("does not throw for an oversized unreferenced JSON file", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "runner-strict-scope-"));
    roots.push(root);
    fs.mkdirSync(path.join(root, "src"));
    fs.mkdirSync(path.join(root, "coverage"));
    fs.writeFileSync(path.join(root, "tsconfig.json"), "{}");
    fs.writeFileSync(path.join(root, "src/main.ts"), "export const main = 1;");
    fs.writeFileSync(path.join(root, "coverage/coverage-summary.json"), JSON.stringify({ report: "x".repeat(100) }));

    expect(collectArchitectureFacts(root, {
      ...config, captureLimits: { maxFileBytes: 32 }, compat: { strict: true },
    }).files.toArray().map(({ filePath }) => filePath)).toEqual(["src/main.ts"]);
  });

  it("throws for an oversized file imported by an in-scope source", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "runner-strict-resolution-scope-"));
    roots.push(root);
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "tsconfig.json"), JSON.stringify({
      compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext", resolveJsonModule: true },
    }));
    fs.writeFileSync(path.join(root, "src/main.ts"), "import data from \"../data.json\"; export const main = data.value;");
    fs.writeFileSync(path.join(root, "data.json"), JSON.stringify({ value: "x".repeat(500) }));

    expect(() => collectArchitectureFacts(root, {
      ...config, captureLimits: { maxFileBytes: 128 }, compat: { strict: true },
    })).toThrow("Snapshot limit (too-large): data.json");
  });

  it("keeps tree-only sourceGlobs: [] not-selected limits and empty directories while scoping query capture limits", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "runner-tree-only-scope-"));
    roots.push(root);
    fs.mkdirSync(path.join(root, "src/empty"), { recursive: true });
    fs.writeFileSync(path.join(root, "src/main.ts"), "export const main = 1;\n");
    fs.writeFileSync(path.join(root, "src/extra.py"), `${"x".repeat(80)}\n`);

    const emptyDirectory = defineFactKey<boolean>("empty-directory");
    const treeModel = collectArchitectureFacts(root, {
      layers: [], moduleKind: () => "production", rules: [() => []], sourceGlobs: [], sourceRoots: ["src"],
      compat: { strict: true },
      queries: [
        createRepositoryTreeQuery({ id: "tree", include: (filePath) => filePath.endsWith(".ts") }),
        { collect: ({ files }) => [files.directoryExists(files.absolute("src/empty"))], key: emptyDirectory },
      ],
    });
    expect(treeModel.facts.read(emptyDirectory)).toEqual([true]);
    expect(treeModel.facts.read({ id: "tree" })).toEqual([expect.objectContaining({ directoryPath: "src", selectedFiles: ["src/main.ts"] })]);
    expect(treeModel.provenance.limits).toEqual([expect.objectContaining({ kind: "file", path: "src/extra.py", reason: "not-selected" })]);

    expect(() => collectArchitectureFacts(root, {
      layers: [], moduleKind: () => "production", rules: [() => []], sourceGlobs: [], sourceRoots: ["src"],
      captureLimits: { maxFileBytes: 32 }, compat: { strict: true },
      queries: [createRepositoryFileQuery({ id: "metrics", include: (filePath) => filePath.endsWith(".py") })],
    })).toThrow("Snapshot limit (too-large): src/extra.py");
  });
});

describe("SnapshotInput and root metadata compatibility", () => {
  it("accepts pre-inventory SnapshotInput without directories across runner and openEngine", () => {
    const { directories: _directories, ...legacy } = snapshotFromFiles({
      "tsconfig.json": "{}",
      "src/main.ts": "export const main = 1;",
    });
    expect(_directories).toEqual(["src"]);
    const input: SnapshotInput = legacy;

    expect(collectArchitectureFacts(input, config).files.toArray().map(({ filePath }) => filePath)).toEqual(["src/main.ts"]);
    expect(runArchitecture(input, {
      ...config,
      rules: [(model) => model.files.toArray().map(({ filePath }) => finding("seen", filePath, "w", "y", "h"))],
    }).map(({ ruleId, source }) => [ruleId, source.filePath])).toEqual([["seen", "src/main.ts"]]);
    expect(openEngine(input, { providers: [typescript({ tsconfig: "tsconfig.json" })] })
      .query().declarations({ name: "main" }).one().name).toBe("main");
  });

  it("treats malformed root package.json as a typed parse-error for participating providers only", () => {
    const snapshot = snapshotFromFiles({
      "package.json": "{ invalid",
      "tsconfig.json": "{}",
      "src/main.ts": "export const main = 1;",
    });

    const engineResult = openEngine(snapshot, { providers: [typescript({ tsconfig: "tsconfig.json" })] })
      .query().files("src/main.ts").imports().expect(0);
    expect(engineResult.ok).toBe(false);
    expect(engineResult.limits).toContainEqual(expect.objectContaining({
      kind: "parse-error", location: { file: "package.json" }, provider: "typescript",
    }));

    const model = collectArchitectureFacts(snapshot, config);
    expect(model.facts.read(sourceTreeFactsKey)[0]?.inputErrors).toEqual([
      expect.objectContaining({ filePath: "package.json" }),
    ]);
    expect(queryModel(model).query().files("src/main.ts").imports().expect(0).ok).toBe(false);
    expect(() => collectArchitectureFacts(snapshot, { ...config, compat: { strict: true } })).toThrow(expect.objectContaining({
      filePath: "package.json", kind: "parse-error", name: "SyntaxError",
      message: expect.stringMatching(/^WHAT: package\.json is not valid JSON: .*\nWHY: .*\nHOW: .*$/u),
    }));

    const treeOnly = collectArchitectureFacts(snapshot, {
      layers: [], moduleKind: () => "production", rules: [() => []], sourceGlobs: [], sourceRoots: ["src"],
      queries: [createRepositoryTreeQuery({ id: "tree", include: (filePath) => filePath.endsWith(".ts") })],
    });
    expect(treeOnly.provenance.limits).toEqual([]);
  });
});
