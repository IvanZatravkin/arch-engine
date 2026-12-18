import { describe, expect, it } from "@jest/globals";

import { createSnapshot, snapshotFromFiles, SnapshotFileSystem, type UncapturedEntry } from "../snapshot";
import { workspaceMembership, workspacePackages } from "./workspace-membership";

const membership = (files: Readonly<Record<string, string>>) =>
  workspaceMembership(new SnapshotFileSystem(snapshotFromFiles(files)));

const packages = (files: Readonly<Record<string, string>>) =>
  workspacePackages(new SnapshotFileSystem(snapshotFromFiles(files)));

describe("workspace package membership", () => {
  it("uses package.json workspace patterns only when pnpm metadata is absent", () => {
    const result = membership({
      "package.json": "{\"workspaces\":{\"packages\":[\"packages/*\", \"apps/*/\"]}}",
      "packages/calc/package.json": "{\"name\":\"calc\"}",
      "apps/web/package.json": "{\"name\":\"web\"}",
      "outside/package.json": "{\"name\":\"outside\"}",
    });

    expect(result.members).toEqual(new Map([
      ["calc", "packages/calc"],
      ["web", "apps/web"],
    ]));
    expect(result.ambiguous).toEqual(new Map());
    expect(result.inputErrors).toEqual([]);
    expect(packages({
      "package.json": "{\"workspaces\":{\"packages\":[\"packages/*\", \"apps/*/\"]}}",
      "packages/calc/package.json": "{\"name\":\"calc\"}",
      "apps/web/package.json": "{\"name\":\"web\"}",
      "outside/package.json": "{\"name\":\"outside\"}",
    })).toEqual(new Map([
      ["calc", ["packages/calc"]],
      ["web", ["apps/web"]],
    ]));
  });

  it("applies exclusions before package-name ambiguity regardless of pattern order", () => {
    for (const exclusion of ["!packages/copy", "!./packages/copy", "!x/../packages/copy"]) {
      for (const patterns of [
        [exclusion, "!**/excluded/**", "./{packages,apps}/**"],
        ["./{packages,apps}/**", "!**/excluded/**", exclusion],
      ]) {
        const result = membership({
          "package.json": JSON.stringify({ workspaces: ["**"] }),
          "pnpm-workspace.yaml": `packages:\n${patterns.map((entry) => `  - "${entry}"`).join("\n")}\n`,
          "packages/calc/package.json": "{\"name\":\"@local/calc\"}",
          "packages/copy/package.json": "{\"name\":\"@local/calc\"}",
          "packages/excluded/nested/package.json": "{\"name\":\"nested\"}",
          "packages/excluded/package.json": "{\"name\":\"root\"}",
          "packages/one/package.json": "{\"name\":\"duplicate\"}",
          "apps/two/package.json": "{\"name\":\"duplicate\"}",
          "outside/package.json": "{\"name\":\"outside\"}",
        });

        expect(result.members).toEqual(new Map([["@local/calc", "packages/calc"]]));
        expect(result.ambiguous).toEqual(new Map([["duplicate", ["apps/two", "packages/one"]]]));
        expect(result.inputErrors).toEqual([]);
      }
    }
  });

  it("reports duplicate package names independently in ambiguous and workspacePackages", () => {
    const files = {
      "pnpm-workspace.yaml": "packages: [\"packages/*/\"]",
      "packages/one/package.json": "{\"name\":\"duplicate\"}",
      "packages/two/package.json": "{\"name\":\"duplicate\"}",
    };

    const result = membership(files);
    expect(result.members).toEqual(new Map());
    expect(result.ambiguous).toEqual(new Map([["duplicate", ["packages/one", "packages/two"]]]));
    expect(result.inputErrors).toEqual([]);
    expect(packages(files)).toEqual(new Map([["duplicate", ["packages/one", "packages/two"]]]));
  });

  it("blocks fallback to package.json workspaces and emits parse-error when pnpm metadata is invalid", () => {
    for (const yaml of [
      "packages: [\"packages/*\", false]",
      "packages: [\"packages/*\"",
      "packages: [\"packages/*\"]\npackages: []",
      "packages: !unknown [\"packages/*\"]",
      "packages: [\"packages/*\"]\n---\npackages: []",
      "packages: &loop [\"packages/*\", *loop]",
      "packages: [\"packages/*\", \"!\"]",
      "packages: [\"packages/*\", \"! \"]",
      "packages: [\"packages/*\", \" \"]",
      "packages: [\"packages/*\", \"!${WORKSPACE_EXCLUDE}\"]",
      "packages: [\"packages/{unclosed\"]",
    ]) {
      const result = membership({
        "package.json": "{\"workspaces\":[\"packages/*\"]}",
        "pnpm-workspace.yaml": yaml,
        "packages/calc/package.json": "{\"name\":\"calc\"}",
      });

      expect(result.members).toEqual(new Map());
      expect(result.ambiguous).toEqual(new Map());
      expect(result.inputErrors).toEqual([
        { detail: expect.any(String), filePath: "pnpm-workspace.yaml", kind: "parse-error" },
      ]);
      expect(packages({
        "package.json": "{\"workspaces\":[\"packages/*\"]}",
        "pnpm-workspace.yaml": yaml,
        "packages/calc/package.json": "{\"name\":\"calc\"}",
      })).toEqual(new Map());
    }
  });

  it("blocks fallback and emits parse-error when pnpm metadata is omitted or uncaptured", () => {
    for (const entry of [
      { kind: "file" as const, path: "pnpm-workspace.yaml", reason: "not-selected" as const },
      { kind: "symlink" as const, path: "pnpm-workspace.yaml", reason: "symlink-not-followed" as const },
    ]) {
      const snapshot = createSnapshot({
        files: {
          "package.json": "{\"workspaces\":[\"packages/*\"]}",
          "packages/calc/package.json": "{\"name\":\"calc\"}",
        },
        label: "uncaptured-pnpm",
        source: "memory",
        uncaptured: [entry],
      });
      const result = workspaceMembership(new SnapshotFileSystem(snapshot));

      expect(result.members).toEqual(new Map());
      expect(result.ambiguous).toEqual(new Map());
      expect(result.inputErrors).toEqual([
        { detail: expect.any(String), filePath: "pnpm-workspace.yaml", kind: "parse-error" },
      ]);
    }
  });

  it("supports custom glob matchers while preserving normalized exclusion semantics", () => {
    const seen: { filePath: string; pattern: string }[] = [];
    const files = new SnapshotFileSystem(snapshotFromFiles({
      "pnpm-workspace.yaml": "packages:\n  - \"packages/*\"\n  - \"!packages/skip\"\n",
      "packages/keep/package.json": "{\"name\":\"keep\"}",
      "packages/skip/package.json": "{\"name\":\"skip\"}",
    }));

    const result = workspaceMembership(files, (pattern, filePath) => {
      seen.push({ filePath, pattern });
      return pattern.endsWith("*/package.json")
        ? filePath.startsWith(pattern.slice(0, -14)) && filePath.endsWith("/package.json")
        : pattern === filePath;
    });

    expect(result.members).toEqual(new Map([["keep", "packages/keep"]]));
    expect(result.ambiguous).toEqual(new Map());
    expect(result.inputErrors).toEqual([]);
    expect(seen).toContainEqual({ filePath: "packages/skip/package.json", pattern: "packages/skip/package.json" });
  });

  it("records parse-error limits for malformed root or matched member manifests without failing on vetoed manifests", () => {
    const brokenRoot = membership({
      "package.json": "{ invalid json",
      "packages/calc/package.json": "{\"name\":\"calc\"}",
    });
    expect(brokenRoot.members).toEqual(new Map());
    expect(brokenRoot.inputErrors).toEqual([
      { detail: expect.any(String), filePath: "package.json", kind: "parse-error" },
    ]);

    const brokenMember = membership({
      "pnpm-workspace.yaml": "packages:\n  - \"packages/*\"\n  - \"!packages/vetoed\"\n",
      "packages/calc/package.json": "{\"name\":\"calc\"}",
      "packages/broken/package.json": "{ invalid json",
      "packages/vetoed/package.json": "{ ignored json",
    });
    expect(brokenMember.members).toEqual(new Map([["calc", "packages/calc"]]));
    expect(brokenMember.ambiguous).toEqual(new Map());
    expect(brokenMember.inputErrors).toEqual([
      { detail: expect.any(String), filePath: "packages/broken/package.json", kind: "parse-error" },
    ]);
  });

  it("treats a root manifest left out by capture selection as absent, but reports a root that failed to capture", () => {
    const captured = (uncaptured: readonly UncapturedEntry[]) => workspaceMembership(new SnapshotFileSystem(createSnapshot({
      files: { "packages/calc/package.json": "{\"name\":\"calc\"}" },
      label: "partial-root",
      source: "memory",
      uncaptured,
    })));

    expect(captured([{ kind: "file", path: "package.json", reason: "not-selected" }]).inputErrors).toEqual([]);
    expect(captured([{ kind: "file", path: "package.json", reason: "too-large", size: 64 }]).inputErrors).toEqual([
      { detail: expect.any(String), filePath: "package.json", kind: "parse-error" },
    ]);
    expect(captured([{ kind: "file", path: "pnpm-workspace.yaml", reason: "not-selected" }]).inputErrors).toEqual([
      { detail: expect.any(String), filePath: "pnpm-workspace.yaml", kind: "parse-error" },
    ]);
  });

  it("accepts pnpm-workspace.yaml without a packages key while rejecting non-sequence packages", () => {
    const singlePackage = membership({
      "package.json": "{\"workspaces\":[\"packages/*\"]}",
      "pnpm-workspace.yaml": "onlyBuiltDependencies:\n  - esbuild\n",
      "packages/calc/package.json": "{\"name\":\"calc\"}",
    });
    expect(singlePackage.members).toEqual(new Map());
    expect(singlePackage.ambiguous).toEqual(new Map());
    expect(singlePackage.inputErrors).toEqual([]);

    const badPackages = membership({ "pnpm-workspace.yaml": "packages: \"bad\"\n" });
    expect(badPackages.inputErrors).toEqual([
      { detail: "pnpm-workspace.yaml must define a packages sequence", filePath: "pnpm-workspace.yaml", kind: "parse-error" },
    ]);
  });
});
