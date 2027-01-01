import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, jest } from "@jest/globals";

import { collectArchitectureFacts, type ArchitectureConfig } from "../core";
import { createRepositoryFileQuery, createRepositoryTreeQuery, sourceTreeFactsKey, sourceTreeQuery } from "../querying";
import { SnapshotFileSystem, captureDirectory, captureGit, createSnapshot, installedDependencyTypes, planCapture, snapshotFromFiles, snapshotLimits, type SnapshotInput } from "./index";

const directories: string[] = [];

const tree = (files: Readonly<Record<string, string>>): string => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-test-")));
  directories.push(root);
  for (const [filePath, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, filePath)), { recursive: true });
    fs.writeFileSync(path.join(root, filePath), text);
  }
  return root;
};

afterEach(() => directories.splice(0).forEach((directory) => fs.rmSync(directory, { force: true, recursive: true })));

const config: ArchitectureConfig = {
  layers: [], moduleKind: () => "production", queries: [sourceTreeQuery], rules: [() => []],
  sourceGlobs: ["src/**/*.ts"], sourceRoots: ["src"], tsConfigFilePath: "tsconfig.json",
};

describe("directory capture", () => {
  it("retains skipped content limits at both symlink and target paths", () => {
    const root = tree({ "src/real.ts": "export const real = 1;" });
    fs.symlinkSync("real.ts", path.join(root, "src/link.ts"));
    const snapshot = captureDirectory(root, "fixture", { maxFileBytes: 4 });
    expect(snapshot.links).toEqual({ "src/link.ts": "src/real.ts" });
    expect(snapshot.uncaptured).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "file", path: "src/link.ts", reason: "too-large" }),
      expect.objectContaining({ kind: "file", path: "src/real.ts", reason: "too-large" }),
    ]));
  });

  it("follows in-root file symlinks and inventories everything else it does not read", () => {
    const root = tree({
      "src/real.ts": "export const real = 1;\n",
      "outside.ts": "export const outside = 1;",
      "src/extra.py": "class Extra: pass",
      "assets/model.bin": "binary",
      "big.json": "x".repeat(64),
      "node_modules/pkg/index.js": "module.exports = 1;",
      "other-worktree/.git": "gitdir: elsewhere",
      "other-worktree/inside.ts": "export const inside = 1;",
    });
    fs.symlinkSync("real.ts", path.join(root, "src/link.ts"));
    fs.symlinkSync("../../outside.ts", path.join(root, "src/escape.ts"));
    fs.symlinkSync("missing.ts", path.join(root, "src/dangling.ts"));
    const snapshot = captureDirectory(root, "fixture", { maxFileBytes: 32 });
    expect(snapshot.links).toEqual({ "src/link.ts": "src/real.ts" });
    expect(snapshot.files["src/link.ts"]).toBe("export const real = 1;\n");
    expect(Object.keys(snapshot.files).sort()).toEqual(["outside.ts", "src/link.ts", "src/real.ts"]);
    expect(snapshot.uncaptured).toEqual(expect.arrayContaining([
      { kind: "directory", path: "node_modules", reason: "dependency-or-vcs-directory" },
      { kind: "directory", path: "other-worktree", reason: "nested-repository" },
      { kind: "file", path: "assets/model.bin", reason: "not-selected", size: 6 },
      { kind: "file", path: "big.json", reason: "too-large", size: 64 },
      { kind: "symlink", path: "src/escape.ts", reason: "symlink-not-followed" },
      { kind: "symlink", path: "src/dangling.ts", reason: "symlink-not-followed" },
    ]));
    expect(snapshotLimits(snapshot).map(({ path: entry }) => entry).sort()).toEqual(["big.json", "other-worktree", "src/dangling.ts", "src/escape.ts", "src/extra.py"]);
    const files = new SnapshotFileSystem(snapshot);
    expect(files.realpath(path.join(root, "src/link.ts"))).toBe(path.join(root, "src/real.ts"));
    expect(files.fileExists(path.join(root, "assets/model.bin"))).toBe(true);
    expect(files.readFile(path.join(root, "assets/model.bin"))).toBeUndefined();
    expect(files.fileExists(path.join(root, "src/escape.ts"))).toBe(false);
    expect(() => captureDirectory(root, "strict", { maxFileBytes: 32, strict: true })).toThrow(/too-large|symlink-not-followed/u);
  });

  it("does not admit excluded dependency content through an in-root symlink", () => {
    const root = tree({
      "src/entry.ts": "export const entry = 1;", "node_modules/local/index.ts": "export const secret = 1;",
      "other/.git": "gitdir: elsewhere", "other/inside.ts": "export const privateCode = 1;",
    });
    fs.symlinkSync("../node_modules/local/index.ts", path.join(root, "src/linked.ts"));
    fs.symlinkSync("../other/inside.ts", path.join(root, "src/alias.ts"));
    const snapshot = captureDirectory(root, "fixture");
    expect(snapshot.files["src/linked.ts"]).toBeUndefined();
    expect(snapshot.uncaptured).toContainEqual({ kind: "symlink", path: "src/linked.ts", reason: "symlink-not-followed" });
    expect(snapshot.files["src/alias.ts"]).toBeUndefined();
    expect(snapshot.uncaptured).toContainEqual({ kind: "symlink", path: "src/alias.ts", reason: "symlink-not-followed" });
  });

  it("preserves empty directories in the snapshot inventory and file system", () => {
    const root = tree({ "src/a.ts": "export const a = 1;" });
    fs.mkdirSync(path.join(root, "src/empty"));
    const snapshot = captureDirectory(root, "empty-dir");
    expect(snapshot.directories).toEqual(["src", "src/empty"]);
    const files = new SnapshotFileSystem(snapshot);
    expect(files.directoryExists(path.join(root, "src/empty"))).toBe(true);
    expect(files.readDirectory(path.join(root, "src/empty"))).toEqual([]);
  });
});

describe("directory input with a budget smaller than the tree", () => {
  it("budgets the config's sources first and reports what it left out instead of crashing", () => {
    const root = tree({
      "tsconfig.json": "{}", "scratch-dir/a.json": "x".repeat(600), "scratch-dir/b.json": "x".repeat(600),
      "scratch-dir/extra.ts": `export const extra = 1;${" ".repeat(600)}`, "src/main.ts": "import '../scratch-dir/extra'; export const main = 1;",
    });
    const model = collectArchitectureFacts(root, { ...config, captureLimits: { maxTotalBytes: 1000 } });
    expect(model.files.toArray().map(({ filePath }) => filePath)).toEqual(["src/main.ts"]);
    expect(model.facts.read(sourceTreeFactsKey)[0].unresolvedImports).toEqual([{ filePath: "src/main.ts", kind: "import", line: 1, specifier: "../scratch-dir/extra", targetFile: "scratch-dir/extra.ts", typeOnly: false }]);
    expect(model.provenance.limits.map(({ path: entry, reason }) => `${reason} ${entry}`).sort()).toEqual(["over-budget scratch-dir/b.json", "over-budget scratch-dir/extra.ts"]);
    expect(() => collectArchitectureFacts(root, { ...config, captureLimits: { maxTotalBytes: 1000 }, compat: { strict: true } })).toThrow(/over-budget/u);
  });

  it("honors strict capture limits for a prebuilt snapshot", () => {
    const snapshot = createSnapshot({
      files: { "src/a.ts": "export const a = 1;", "tsconfig.json": "{}" }, label: "partial", source: "memory",
      uncaptured: [{ kind: "file", path: "src/b.ts", reason: "too-large", size: 99 }, { kind: "file", path: "assets/logo.png", reason: "not-selected" }],
    });
    expect(() => collectArchitectureFacts(snapshot, { ...config, compat: { strict: true } })).toThrow(/Snapshot limit \(too-large\): src\/b.ts/u);
    expect(collectArchitectureFacts(createSnapshot({
      files: snapshot.files, label: "only-unselected-asset", source: "memory", uncaptured: [snapshot.uncaptured[1]!],
    }), { ...config, compat: { strict: true } })).toBeDefined();
  });

  it("rejects an over-budget imported dependency outside the source globs in strict mode", () => {
    const snapshot = createSnapshot({
      files: { "tsconfig.json": "{}", "src/a.ts": "import { b } from '../shared/b'; export const a = b;" },
      label: "over-budget-import", source: "memory", uncaptured: [{ kind: "file", path: "shared/b.ts", reason: "too-large", size: 99 }],
    });
    expect(() => collectArchitectureFacts(snapshot, { ...config, compat: { strict: true } })).toThrow("Snapshot limit (too-large): shared/b.ts");
  });
});

describe("capture priority", () => {
  it("reads required files, then resolution files, then queried files, whatever the walk order", () => {
    const plan = planCapture([
      { path: ".junk/queried.md", size: 350 }, { path: ".junk/extra.ts", size: 90 },
      { path: "src/main.ts", size: 200 }, { path: "tsconfig.json", size: 20 },
    ], { maxTotalBytes: 400, queried: (filePath) => filePath.endsWith(".md"), required: (filePath) => filePath.startsWith("src/") });
    expect([...plan.read].sort()).toEqual([".junk/extra.ts", "src/main.ts", "tsconfig.json"]);
    expect(plan.skipped).toEqual([{ kind: "file", path: ".junk/queried.md", reason: "over-budget", size: 350 }]);
  });

  it("does not let a glob that matches an excluded directory starve the real sources", () => {
    const root = tree({
      "tsconfig.json": "{}", "scratch-dir/scratch.ts": `export const scratch = 1;${" ".repeat(969)}`, "src/a.ts": "export const a = 1;",
    });
    const model = collectArchitectureFacts(root, {
      ...config, sourceGlobs: ["**/*.ts"], excludedDirectories: ["scratch-dir"], captureLimits: { maxTotalBytes: 1000 },
    });
    expect(model.files.toArray().map(({ filePath }) => filePath)).toEqual(["src/a.ts"]);
    expect(model.provenance.limits.map(({ path: entry, reason }) => `${reason} ${entry}`)).toEqual(["over-budget scratch-dir/scratch.ts"]);
  });
});

describe("git capture", () => {
  it("retains skipped content limits at both symlink and target paths", () => {
    const root = tree({ "src/real.ts": "export const real = 1;" });
    fs.symlinkSync("real.ts", path.join(root, "src/link.ts"));
    const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "fixture");
    const snapshot = captureGit(root, "HEAD", { maxFileBytes: 4 });
    expect(snapshot.links).toEqual({ "src/link.ts": "src/real.ts" });
    expect(snapshot.uncaptured).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "file", path: "src/link.ts", reason: "too-large" }),
      expect.objectContaining({ kind: "file", path: "src/real.ts", reason: "too-large" }),
    ]));
  });

  it("captures the same files and links as the directory it was committed from, without a checkout", () => {
    const root = tree({ "src/real.ts": "export const real = 1;\n", "src/nested/deep.ts": "export {};", "assets/model.bin": "binary", "package.json": "{}" });
    fs.symlinkSync("real.ts", path.join(root, "src/link.ts"));
    fs.symlinkSync("../../outside", path.join(root, "src/escape.ts"));
    const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "fixture");
    const revision = git("rev-parse", "HEAD");
    const fromGit = captureGit(root, "HEAD");
    const fromDirectory = captureDirectory(root, "HEAD");
    expect(fromGit).toMatchObject({ links: fromDirectory.links, revision, source: "git" });
    expect(fromGit.files).toEqual(fromDirectory.files);
    expect(fromGit.uncaptured).toEqual(expect.arrayContaining(fromDirectory.uncaptured.filter(({ path: entry }) => !entry.startsWith(".git"))));
    expect(fromGit.uncaptured).toContainEqual({ kind: "symlink", path: "src/escape.ts", reason: "symlink-not-followed" });
    expect(() => captureGit(root, "--output=x")).toThrow("Invalid Git revision");
  });
});

describe("analysis reads only the snapshot", () => {
  const readers = ["readFileSync", "statSync", "lstatSync", "readdirSync", "existsSync", "realpathSync", "openSync", "accessSync"] as const;
  const withoutDisk = <T>(run: () => T): T => {
    const calls: string[] = [];
    for (const name of readers) jest.spyOn(fs, name).mockImplementation(((...args: unknown[]) => { calls.push(`${name} ${String(args[0])}`); throw new Error("disk read"); }) as never);
    try {
      const result = run();
      expect(calls).toEqual([]);
      return result;
    } finally { jest.restoreAllMocks(); }
  };

  it("makes no file-system call and never sees a file created after capture", () => {
    const root = tree({
      "tsconfig.json": "{}", "src/main.ts": "import './late'; import './present'; export const main = 1;", "src/present.ts": "export const present = 1;",
    });
    const snapshot = captureDirectory(root, "fixture");
    fs.writeFileSync(path.join(root, "src/late.ts"), "export const late = 1;");
    collectArchitectureFacts(snapshot, config);
    const model = withoutDisk(() => collectArchitectureFacts(snapshot, config));
    expect(model.moduleEdges.toArray().map(({ target }) => target)).toEqual(["src/present.ts"]);
    expect(model.facts.read(sourceTreeFactsKey)[0].unresolvedImports).toEqual([{ filePath: "src/main.ts", kind: "import", line: 1, specifier: "./late", typeOnly: false }]);
  });

  it("resolves a normal import, records an unresolved one and never reads an ambient file outside the snapshot", () => {
    const root = tree({
      "tsconfig.json": "{}", "src/normal.ts": "export const normal = 1;",
      "src/main.ts": "import { normal } from './normal'; import './missing'; export const used = [normal, ambientHelper()];",
    });
    const matrix = { ...config, includeSymbolRelations: true, sourceGlobs: ["src/**/*.ts", "types/**/*.d.ts"], sourceRoots: ["src", "types"] };
    const snapshot = captureDirectory(root, "fixture");
    fs.mkdirSync(path.join(root, "types"));
    fs.writeFileSync(path.join(root, "types/ambient.d.ts"), "declare function ambientHelper(): number;");
    collectArchitectureFacts(snapshot, matrix);
    const model = withoutDisk(() => collectArchitectureFacts(snapshot, matrix));
    const parsed = model.facts.read(sourceTreeFactsKey)[0];
    expect(parsed.consumers.map(({ consumer, target }) => `${consumer} -> ${target}`)).toEqual(["src/main.ts -> src/normal.ts"]);
    expect(parsed.unresolvedImports?.map(({ filePath, line, specifier }) => `${filePath}:${line} ${specifier}`)).toEqual(["src/main.ts:1 ./missing"]);
    expect(parsed.symbolRelations?.filter(({ kind }) => kind === "call").map((relation) => relation.targetText)).toEqual(["ambientHelper"]);
    expect(model.files.toArray().map(({ filePath }) => filePath)).toEqual(["src/main.ts", "src/normal.ts"]);
  });

  it("serves installed package types only when the dependency view is on, and facts say which mode ran", () => {
    const root = tree({
      "tsconfig.json": "{}", "src/main.ts": "import { Thing } from 'pkg'; export const made = new Thing();",
      "node_modules/pkg/package.json": JSON.stringify({ name: "pkg", types: "index.d.ts" }),
      "node_modules/pkg/index.d.ts": "export declare class Thing {}",
    });
    const snapshot = captureDirectory(root, "fixture");
    const withTypes = { ...config, includeSymbolRelations: true };
    const pure = collectArchitectureFacts(snapshot, withTypes);
    const installed = collectArchitectureFacts(new SnapshotFileSystem(snapshot, installedDependencyTypes()), withTypes);
    const construct = (model: typeof pure) => model.facts.read(sourceTreeFactsKey)[0].symbolRelations?.find(({ kind }) => kind === "construct");
    expect(pure.provenance).toMatchObject({ dependencyTypes: "off", snapshot: { fingerprint: snapshot.fingerprint, source: "directory" } });
    expect(installed.provenance.dependencyTypes).toBe("installed");
    expect(construct(pure)).toMatchObject({ targetText: expect.any(String) });
    expect(construct(installed)).toMatchObject({ external: true, target: { name: "Thing" } });
  });
});

describe("repository metrics and tree", () => {
  it("count a symlink under its own path and skip dependency directories, from the snapshot alone", () => {
    const snapshot = snapshotFromFiles({ "src/a.ts": "one\ntwo\n", "src/link.ts": "one\ntwo\n", "node_modules/x/y.ts": "never" });
    const model = collectArchitectureFacts(new SnapshotFileSystem({ ...snapshot, links: { "src/link.ts": "src/a.ts" } }), {
      layers: [], moduleKind: () => "production", rules: [() => []], sourceGlobs: [], sourceRoots: ["src"],
      queries: [createRepositoryFileQuery({ id: "metrics", include: (filePath) => filePath.endsWith(".ts") }), createRepositoryTreeQuery({ id: "tree", include: (filePath) => filePath.endsWith(".ts") })],
    });
    expect(model.facts.read({ id: "metrics" })).toEqual([
      { characterCount: 8, filePath: "src/a.ts", lineCount: 2 },
      { characterCount: 8, filePath: "src/link.ts", lineCount: 2 },
    ]);
    expect(model.facts.read({ id: "tree" })).toEqual([expect.objectContaining({ directoryPath: "src", selectedFiles: ["src/a.ts", "src/link.ts"] })]);
  });

  it("leaves out a file the capture limited, and rejects one that was never selected", () => {
    const run = (reason: "not-selected" | "too-large") => collectArchitectureFacts(new SnapshotFileSystem(createSnapshot({
      files: { "src/a.ts": "one\n" }, label: "limited", source: "memory", uncaptured: [{ kind: "file", path: "src/b.ts", reason, size: 9 }],
    })), {
      layers: [], moduleKind: () => "production", rules: [() => []], sourceGlobs: [], sourceRoots: ["src"],
      queries: [createRepositoryFileQuery({ id: "metrics", include: (filePath) => filePath.endsWith(".ts") })],
    });
    expect(run("too-large").facts.read({ id: "metrics" })).toEqual([{ characterCount: 4, filePath: "src/a.ts", lineCount: 1 }]);
    expect(() => run("not-selected")).toThrow("Repository file was not captured: src/b.ts");
  });

  it("accepts pre-inventory SnapshotInput and retains tree-only not-selected limits", () => {
    const { directories: _directories, ...legacy } = createSnapshot({
      files: { "src/a.ts": "one\n" }, label: "legacy", source: "memory",
      uncaptured: [{ kind: "file", path: "src/extra.py", reason: "not-selected", size: 4 }],
    });
    expect(_directories).toEqual(["src"]);
    const input: SnapshotInput = legacy;
    const files = new SnapshotFileSystem(input);
    expect(files.directoryExists(files.absolute("src"))).toBe(true);
    expect(snapshotLimits(input).map(({ path: entry, reason }) => [entry, reason])).toEqual([["src/extra.py", "not-selected"]]);
    const model = collectArchitectureFacts(input, {
      layers: [], moduleKind: () => "production", rules: [() => []], sourceGlobs: [], sourceRoots: ["src"],
      queries: [createRepositoryTreeQuery({ id: "tree", include: (filePath) => filePath.endsWith(".ts") })],
    });
    expect(model.facts.read({ id: "tree" })).toEqual([expect.objectContaining({ directoryPath: "src", selectedFiles: ["src/a.ts"] })]);
    expect(model.provenance.limits).toEqual([{ kind: "file", path: "src/extra.py", reason: "not-selected", size: 4 }]);
  });
});
