import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "@jest/globals";

import { collectArchitectureFacts, type ArchitectureConfig } from "../core/runner";
import { captureDirectory, defaultCapture } from "../snapshot";
import { createRepositoryFileQuery, sourceTreeFactsKey, sourceTreeQuery } from "./index";

const roots: string[] = [];

const makeTempRepo = (prefix: string, files: Record<string, string>): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(root);
  for (const [relativePath, content] of Object.entries(files)) {
    const fullPath = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content);
  }
  return root;
};

const baseConfig = (overrides: Partial<ArchitectureConfig> = {}): ArchitectureConfig => ({
  layers: [],
  moduleKind: () => "production",
  queries: [sourceTreeQuery],
  rules: [() => []],
  sourceGlobs: ["src/**/*.ts"],
  sourceRoots: ["src"],
  tsConfigFilePath: "tsconfig.json",
  ...overrides,
});

afterEach(() => roots.splice(0).forEach((root) => fs.rmSync(root, { force: true, recursive: true })));

describe("workspace manifest capture (finding 43)", () => {
  const workspaceFiles = {
    "aaa.json": JSON.stringify({ pad: "x".repeat(200) }),
    "packages/a/package.json": JSON.stringify({ name: "@ws/a" }),
    "packages/a/src/index.ts": "import { value } from \"@ws/b\"; export const result = value;",
    "packages/b/package.json": JSON.stringify({ exports: { ".": "./src/index.ts" }, name: "@ws/b" }),
    "packages/b/src/index.ts": "export const value = 1;",
    "pnpm-workspace.yaml": "packages:\n  - \"packages/*\"\n",
    "tsconfig.json": "{}",
  };

  it("captures pnpm-workspace.yaml with manifest priority and matches CLI internal imports", () => {
    const root = makeTempRepo("q14-pnpm-ws-", workspaceFiles);
    const wsConfig = baseConfig({
      sourceGlobs: ["packages/*/src/**/*.ts"],
      sourceRoots: ["packages/a/src", "packages/b/src"],
    });
    const tierZeroBytes = Object.entries(workspaceFiles)
      .filter(([filePath]) => filePath !== "aaa.json")
      .reduce((total, [, content]) => total + Buffer.byteLength(content), 0);

    const coreModel = collectArchitectureFacts(root, {
      ...wsConfig,
      captureLimits: { maxTotalBytes: tierZeroBytes },
    });
    const cliSnapshot = captureDirectory(root, "ws", {
      capture: (filePath) => defaultCapture(filePath) || filePath.endsWith(".yaml"),
    });
    const cliModel = collectArchitectureFacts(cliSnapshot, wsConfig);

    const coreFacts = coreModel.facts.read(sourceTreeFactsKey)[0];
    const cliFacts = cliModel.facts.read(sourceTreeFactsKey)[0];
    expect(coreFacts?.consumers).toEqual([
      expect.objectContaining({
        consumer: "packages/a/src/index.ts",
        kind: "import",
        specifier: "@ws/b",
        target: "packages/b/src/index.ts",
        typeOnly: false,
      }),
    ]);
    expect(coreFacts?.consumers).toEqual(cliFacts?.consumers);
    expect(coreFacts?.externalImports).toBeUndefined();
    expect(coreFacts?.inputErrors).toBeUndefined();
    expect(coreModel.provenance.limits).toContainEqual(
      expect.objectContaining({ kind: "file", path: "aaa.json", reason: "over-budget" }),
    );
  });

  it("throws in strict mode when pnpm-workspace.yaml exceeds capture limits", () => {
    const root = makeTempRepo("q14-pnpm-strict-", {
      ...workspaceFiles,
      "pnpm-workspace.yaml": `packages:\n  - "packages/*"\n# ${"p".repeat(120)}\n`,
    });
    expect(() => collectArchitectureFacts(root, {
      ...baseConfig({
        sourceGlobs: ["packages/*/src/**/*.ts"],
        sourceRoots: ["packages/a/src", "packages/b/src"],
      }),
      captureLimits: { maxFileBytes: 100 },
      compat: { strict: true },
    })).toThrow("Snapshot limit (too-large): pnpm-workspace.yaml");
  });
});

describe("repository query capture exclusions (finding 58)", () => {
  const docsQuery = () => createRepositoryFileQuery({
    excludeDirectory: (directoryPath) => directoryPath === "vendor",
    id: "docs",
    include: (filePath) => filePath.endsWith(".md"),
  });

  it("excludes query-excluded directories and their descendants from captures and strict budgets", () => {
    const query = docsQuery();
    expect(query.captures?.("vendor/report.md")).toBe(false);
    expect(query.captures?.("vendor/nested/report.md")).toBe(false);
    expect(query.captures?.("docs/note.md")).toBe(true);

    const root = makeTempRepo("q14-repo-exclude-", {
      "docs/note.md": "hello\n",
      "vendor/nested/deep.md": "d".repeat(200),
      "vendor/report.md": "v".repeat(200),
    });
    const model = collectArchitectureFacts(root, {
      captureLimits: { maxFileBytes: 64, maxTotalBytes: 32 },
      compat: { strict: true },
      layers: [],
      moduleKind: () => "production",
      queries: [query],
      rules: [() => []],
      sourceGlobs: [],
      sourceRoots: ["docs"],
    });
    expect(model.facts.read({ id: "docs" })).toEqual([
      { characterCount: 6, filePath: "docs/note.md", lineCount: 1 },
    ]);
    // Non-source `not-selected` entries are filtered out of provenance.limits; any budget hit would throw in strict mode and appear here.
    expect(model.provenance.limits).toEqual([]);
  });

  it("still throws in strict mode for an oversized included sibling", () => {
    const root = makeTempRepo("q14-repo-sibling-", {
      "docs/big.md": "b".repeat(200),
      "docs/note.md": "hello\n",
      "vendor/report.md": "v".repeat(200),
    });
    expect(() => collectArchitectureFacts(root, {
      captureLimits: { maxFileBytes: 64 },
      compat: { strict: true },
      layers: [],
      moduleKind: () => "production",
      queries: [docsQuery()],
      rules: [() => []],
      sourceGlobs: [],
      sourceRoots: ["docs"],
    })).toThrow("Snapshot limit (too-large): docs/big.md");
  });
});

describe("dot repository root traversal and containment (finding 71)", () => {
  const fixtureFiles = {
    "lib/b.ts": "export class LibThing {}\n",
    "root.ts": "export class RootThing {}\n",
    "src/a.ts": "export class SrcThing {}\n",
    "src/sub/c.ts": "export class SubThing {}\n",
    "tsconfig.json": "{}",
  };

  it("handles parent, children, ancestors, descendants, siblings, files, classes, and directories for root dot", () => {
    const root = makeTempRepo("q14-dot-root-", fixtureFiles);
    const model = collectArchitectureFacts(root, baseConfig({
      sourceGlobs: ["**/*.ts"],
      sourceRoots: ["."],
    }));

    expect(model.graph.children(".")).toEqual(["lib", "src"]);
    expect(model.graph.parent("src")).toBe(".");
    expect(model.graph.parent("src/sub")).toBe("src");
    expect(model.graph.parent(".")).toBeUndefined();
    expect(model.graph.ancestors("src")).toEqual(["."]);
    expect(model.graph.ancestors("src/sub")).toEqual(["src", "."]);
    expect(model.graph.ancestors(".")).toEqual([]);
    expect(model.graph.descendants(".")).toEqual(["lib", "src", "src/sub"]);
    expect(model.graph.siblings("src")).toEqual(["lib"]);
    expect(model.graph.commonAncestor("src", "lib")).toBe(".");
    expect(model.graph.commonAncestor(".", "src")).toBe(".");
    expect(model.files.inDirectory(".").toArray().map(({ filePath }) => filePath)).toEqual([
      "lib/b.ts",
      "root.ts",
      "src/a.ts",
      "src/sub/c.ts",
    ]);
    expect(model.classes.inDirectory(".").toArray().map(({ name }) => name).sort()).toEqual([
      "LibThing",
      "RootThing",
      "SrcThing",
      "SubThing",
    ]);
    expect(model.directories.under(".").toArray().map(({ directoryPath }) => directoryPath)).toEqual([
      ".",
      "lib",
      "src",
      "src/sub",
    ]);
  });

  it("omits root dot when the catalog does not contain it", () => {
    const root = makeTempRepo("q14-no-dot-root-", fixtureFiles);
    const model = collectArchitectureFacts(root, baseConfig({
      sourceGlobs: ["lib/**/*.ts", "src/**/*.ts"],
      sourceRoots: ["lib", "src"],
    }));

    expect(model.graph.parent("src")).toBeUndefined();
    expect(model.graph.ancestors("src")).toEqual([]);
    expect(model.graph.siblings("src")).toEqual([]);
    expect(model.graph.commonAncestor("src", "lib")).toBeUndefined();
  });
});
