import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, jest } from "@jest/globals";

import { collectArchitectureFacts } from "../core";
import { openEngine, typescript } from "../engine";
import { createRepositoryTreeQuery } from "../querying";
import { captureDirectory, captureDirectoryFileSystem } from "./directory";
import { SnapshotFileSystem } from "./filesystem";
import { captureGit } from "./git";
import { snapshotFromFiles } from "./snapshot";

afterEach(() => {
  jest.restoreAllMocks();
});

describe("directory snapshot file system", () => {
  it("captures a directory and keeps its text stable after the source changes", () => {
    const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-filesystem-")));
    try {
      fs.writeFileSync(path.join(directory, "README.md"), "captured");
      const files = captureDirectoryFileSystem(directory, "fixture", { capture: () => true });
      expect(files.text("README.md")).toBe("captured");
      fs.writeFileSync(path.join(directory, "README.md"), "changed after capture");
      expect(files.text("README.md")).toBe("captured");
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps empty source roots available to repository-tree queries", () => {
    const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-empty-directory-")));
    fs.mkdirSync(path.join(directory, "src"));
    try {
      const model = collectArchitectureFacts(captureDirectoryFileSystem(directory, "fixture").snapshot, {
        layers: [], moduleKind: () => "production", rules: [() => []], sourceGlobs: [], sourceRoots: ["src"],
        queries: [createRepositoryTreeQuery({ id: "tree", include: () => true })],
      });
      expect(model.facts.read({ id: "tree" })).toEqual([{
        childDirectories: [], directSelectedFiles: [], directoryPath: "src", selectedFiles: [],
      }]);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reads snapshots created before the directory inventory was added", () => {
    const { directories: _directories, ...legacySnapshot } = snapshotFromFiles({
      "package.json": "{}", "src/file.ts": "export const main = 1;", "tsconfig.json": "{}",
    });
    expect(_directories).toContain("src");
    expect(new SnapshotFileSystem(legacySnapshot).directoryExists("/__snapshot__/src")).toBe(true);
    const engine = openEngine(legacySnapshot, { cache: false, providers: [typescript({ tsconfig: "tsconfig.json" })] });
    expect(engine.query().declarations({ name: "main" }).one().name).toBe("main");
    const tree = createRepositoryTreeQuery({ id: "legacy-tree", include: () => true });
    const model = collectArchitectureFacts(legacySnapshot, {
      layers: [], moduleKind: () => "production", rules: [() => []], sourceGlobs: [], sourceRoots: ["src"], queries: [tree],
    });
    expect(model.facts.read(tree.key)).toContainEqual(expect.objectContaining({ directoryPath: "src" }));
  });

  it("skips a filtered-out external reports symlink before target I/O or rejection", () => {
    const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-filtered-symlink-")));
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-outside-reports-")));
    try {
      fs.mkdirSync(path.join(directory, "src"));
      fs.mkdirSync(path.join(directory, "reports"));
      fs.writeFileSync(path.join(directory, "src/entry.ts"), "export const entry = 1;");
      fs.writeFileSync(path.join(outside, "summary.json"), "{}");
      const linkPath = path.join(directory, "reports/sym");
      fs.symlinkSync(outside, linkPath);
      const realpathSpy = jest.spyOn(fs, "realpathSync");
      const readlinkSpy = jest.spyOn(fs, "readlinkSync");

      const snapshot = captureDirectory(directory, "fixture", {
        capture: (filePath) => !filePath.startsWith("reports/"),
        strict: true,
      });

      expect(snapshot.files).toEqual({ "src/entry.ts": "export const entry = 1;" });
      expect(snapshot.links).toEqual({});
      expect(snapshot.uncaptured).toContainEqual({ kind: "symlink", path: "reports/sym", reason: "not-selected" });
      expect(snapshot.uncaptured).not.toContainEqual({ kind: "symlink", path: "reports/sym", reason: "symlink-not-followed" });
      expect(realpathSpy).not.toHaveBeenCalledWith(linkPath);
      expect(readlinkSpy).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("does not promote a filtered reports/package.json manifest when capture rejects that path", () => {
    const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-filtered-manifest-")));
    try {
      fs.mkdirSync(path.join(directory, "src"));
      fs.mkdirSync(path.join(directory, "reports"));
      fs.writeFileSync(path.join(directory, "src/entry.ts"), "export const entry = 1;");
      fs.writeFileSync(path.join(directory, "reports/package.json"), JSON.stringify({ name: "report", pad: "x".repeat(80) }));

      const snapshot = captureDirectory(directory, "fixture", {
        capture: (filePath) => !filePath.startsWith("reports/"),
        maxFileBytes: 40,
        maxTotalBytes: 40,
        strict: true,
      });

      expect(snapshot.files).toEqual({ "src/entry.ts": "export const entry = 1;" });
      expect(snapshot.uncaptured).toContainEqual(expect.objectContaining({
        kind: "file",
        path: "reports/package.json",
        reason: "not-selected",
      }));
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("composes a custom capture predicate with default binary exclusions in directory and git capture", () => {
    const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-binary-exclusion-")));
    try {
      fs.mkdirSync(path.join(directory, "src/assets"), { recursive: true });
      fs.mkdirSync(path.join(directory, "dist"), { recursive: true });
      fs.writeFileSync(path.join(directory, "src/entry.ts"), "export const entry = 1;");
      fs.writeFileSync(path.join(directory, "dist/out.ts"), "export const out = 1;");
      fs.writeFileSync(path.join(directory, "src/assets/sprite.png"), Buffer.alloc(512, 0));
      const git = (...args: string[]) => execFileSync("git", ["-C", directory, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
      git("init", "-q");
      git("add", "-A");
      git("commit", "-q", "-m", "fixture");

      const options = {
        capture: (filePath: string) => !filePath.startsWith("dist/"),
        maxFileBytes: 64,
        maxTotalBytes: 64,
        strict: true,
      };
      for (const snapshot of [captureDirectory(directory, "fixture", options), captureGit(directory, "HEAD", options)]) {
        expect(snapshot.files).toEqual({ "src/entry.ts": "export const entry = 1;" });
        expect(snapshot.uncaptured).toEqual(expect.arrayContaining([
          { kind: "file", path: "src/assets/sprite.png", reason: "not-selected", size: 512 },
          { kind: "file", path: "dist/out.ts", reason: "not-selected", size: 21 },
        ]));
      }
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
