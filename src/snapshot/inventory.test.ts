import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, jest } from "@jest/globals";

import { SnapshotFileSystem, captureDirectory, captureGit, snapshotLimits } from "./index";

const roots: string[] = [];
const temporaryRoot = (): string => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-inventory-test-")));
  roots.push(root);
  return root;
};

afterEach(() => {
  jest.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { force: true, recursive: true });
});

describe("large skipped inventories", () => {
  it("appends 150,000 omitted entries through directory and Git capture", () => {
    const count = 150_000;
    const directory = temporaryRoot();
    const entries = Array.from({ length: count }, (_, index) => ({
      name: `file-${String(index).padStart(6, "0")}.bin`,
      isDirectory: () => false,
      isFile: () => true,
      isSymbolicLink: () => false,
    })) as unknown as fs.Dirent[];
    jest.spyOn(fs, "readdirSync").mockImplementation((() => entries) as never);
    jest.spyOn(fs, "statSync").mockReturnValue({ size: 1 } as fs.Stats);
    expect(captureDirectory(directory, "directory", { capture: () => false }).uncaptured).toHaveLength(count);
    jest.restoreAllMocks();

    const repository = temporaryRoot();
    execFileSync("git", ["-C", repository, "init", "-q"]);
    const blob = execFileSync("git", ["-C", repository, "hash-object", "-w", "--stdin"], { input: "x", encoding: "utf8" }).trim();
    const treeInput = Array.from({ length: count }, (_, index) =>
      `100644 blob ${blob}\tfile-${String(index).padStart(6, "0")}.bin`).join("\n") + "\n";
    const tree = execFileSync("git", ["-C", repository, "mktree"], { input: treeInput, encoding: "utf8" }).trim();
    const commit = execFileSync("git", ["-C", repository, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit-tree", tree, "-m", "fixture"], { encoding: "utf8" }).trim();
    expect(captureGit(repository, commit, { capture: () => false }).uncaptured).toHaveLength(count);
  });

  it("skips an excluded dependency symlink before following it", () => {
    const root = temporaryRoot();
    const dependency = temporaryRoot();
    fs.writeFileSync(path.join(root, "entry.ts"), "export const entry = 1;");
    fs.writeFileSync(path.join(dependency, "index.d.ts"), "export declare const dependency: true;");
    fs.symlinkSync(dependency, path.join(root, "node_modules"));

    const snapshot = captureDirectory(root, "fixture", { strict: true });

    expect(snapshot.files["node_modules/index.d.ts"]).toBeUndefined();
    expect(snapshot.uncaptured).toContainEqual({ kind: "directory", path: "node_modules", reason: "dependency-or-vcs-directory" });
  });

  it("refuses source symlinks into excluded directories even when a literal file competes", () => {
    const root = temporaryRoot();
    fs.mkdirSync(path.join(root, "src"));
    fs.mkdirSync(path.join(root, "node_modules/pkg"), { recursive: true });
    fs.writeFileSync(path.join(root, "src/real.ts"), "export const real = 1;");
    fs.symlinkSync("../../src/real.ts", path.join(root, "node_modules/pkg/index.ts"));
    fs.symlinkSync("../node_modules/pkg/index.ts", path.join(root, "src/bad.ts"));

    const snapshot = captureDirectory(root, "fixture");

    expect(snapshot.files).toEqual({ "src/real.ts": "export const real = 1;" });
    expect(snapshot.links).toEqual({});
    expect(snapshot.uncaptured).toContainEqual({ kind: "symlink", path: "src/bad.ts", reason: "symlink-not-followed" });
    expect(() => captureDirectory(root, "strict", { strict: true })).toThrow("Snapshot limit (symlink-not-followed): src/bad.ts");
  });

  it("captures valid in-root aliases without widening filtered targets and keeps nested repo inventory", () => {
    const root = temporaryRoot();
    fs.mkdirSync(path.join(root, "src"));
    fs.mkdirSync(path.join(root, "alias"));
    fs.mkdirSync(path.join(root, "empty"));
    fs.mkdirSync(path.join(root, "vendor/sub/.git"), { recursive: true });
    fs.writeFileSync(path.join(root, "src/real.ts"), "export const real = 1;");
    fs.symlinkSync("../src/real.ts", path.join(root, "alias/ok.ts"));

    const snapshot = captureDirectory(root, "fixture", {
      capture: (filePath) => filePath.startsWith("alias/"),
      strict: true,
    });

    expect(snapshot.files).toEqual({ "alias/ok.ts": "export const real = 1;" });
    expect(snapshot.links).toEqual({ "alias/ok.ts": "src/real.ts" });
    expect(snapshot.directories).toContain("empty");
    expect(snapshot.uncaptured).toContainEqual({ kind: "file", path: "src/real.ts", reason: "not-selected", size: 22 });
    expect(snapshot.uncaptured).toContainEqual({ kind: "directory", path: "vendor/sub", reason: "nested-repository" });
  });

  it("keeps unselected registry source files and wesl.toml as snapshot limits while omitting excluded assets", () => {
    const root = temporaryRoot();
    fs.mkdirSync(path.join(root, "src"));
    fs.mkdirSync(path.join(root, "pkg"));
    fs.mkdirSync(path.join(root, "assets"));
    fs.writeFileSync(path.join(root, "src/main.ts"), "export const main = 1;");
    fs.writeFileSync(path.join(root, "worker.rb"), "def run; end\n");
    fs.writeFileSync(path.join(root, "pkg/wesl.toml"), "root = \"shaders\"\n");
    fs.writeFileSync(path.join(root, "assets/sprite.png"), "png");

    const snapshot = captureDirectory(root, "fixture");

    expect(Object.keys(snapshot.files)).toEqual(["src/main.ts"]);
    expect(snapshotLimits(snapshot).map(({ path: entry, reason }) => [entry, reason]).sort()).toEqual([
      ["pkg/wesl.toml", "not-selected"],
      ["worker.rb", "not-selected"],
    ]);
    expect(new SnapshotFileSystem(snapshot).provenance.limits).toEqual(snapshotLimits(snapshot));
  });
});
