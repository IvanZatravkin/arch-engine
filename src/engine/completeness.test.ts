import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "@jest/globals";

import { captureGit, createSnapshot, snapshotFromFiles } from "../snapshot";
import { openEngine, rust, typescript, unavailable, yaml } from "./index";
import { loadParser } from "./navigation.fixture";

describe("query completeness", () => {
  it("keeps repository-file zero uncertain only for a matching uncaptured symlink", () => {
    const engine = openEngine(createSnapshot({
      files: { "README.md": "captured\n", "src/a.ts": "export const a = 1;", "tsconfig.json": "{}" },
      label: "uncaptured-repository-symlink", source: "memory",
      uncaptured: [{ kind: "symlink", path: "hidden.md", reason: "symlink-not-followed" }],
    }), { providers: [typescript({ tsconfig: "tsconfig.json" })] });
    const missing = engine.query().repositoryFiles("hidden.md").expect(0);
    const knownZero = engine.query().repositoryFiles("absent.md").expect(0);
    expect([missing.count, missing.ok, missing.limits.map(({ kind, location }) => [kind, location?.file])])
      .toEqual([0, false, [["uncaptured", "hidden.md"]]]);
    expect(engine.query().repositoryFiles("README.md").expect(1).ok).toBe(true);
    expect([knownZero.count, knownZero.ok, knownZero.limits]).toEqual([0, true, []]);
  });

  it("keeps repository-file zero uncertain for an unselected Git symlink alias", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "completeness-git-symlink-"));
    try {
      const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
      git("init", "-q");
      fs.mkdirSync(path.join(root, "src"));
      fs.writeFileSync(path.join(root, "README.md"), "captured\n");
      fs.writeFileSync(path.join(root, "src/a.ts"), "export const a = 1;");
      fs.writeFileSync(path.join(root, "tsconfig.json"), "{}");
      fs.symlinkSync("README.md", path.join(root, "hidden.md"));
      git("add", "-A");
      git("commit", "-q", "-m", "unselected-alias");

      const snapshot = captureGit(root, "HEAD", { strict: true });
      expect(snapshot.links).toEqual({});
      expect(snapshot.files["hidden.md"]).toBeUndefined();
      const engine = openEngine(snapshot, { providers: [typescript({ tsconfig: "tsconfig.json" })] });
      const missing = engine.query().repositoryFiles("hidden.md").expect(0);
      const knownZero = engine.query().repositoryFiles("absent.md").expect(0);
      expect([missing.count, missing.ok, missing.limits.map(({ kind, location }) => [kind, location?.file])])
        .toEqual([0, false, [["uncaptured", "hidden.md"]]]);
      expect(engine.query().repositoryFiles("README.md").expect(1).ok).toBe(true);
      expect([knownZero.count, knownZero.ok, knownZero.limits]).toEqual([0, true, []]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps not-selected source inventory uncertain inside its configured population", () => {
    const partial = openEngine(createSnapshot({
      files: { "src/a.ts": "export const a = 1;", "tsconfig.json": "{}" },
      label: "not-selected", source: "memory", uncaptured: [{ kind: "file", path: "src/b.ts", reason: "not-selected" }],
    }), { dependencyTypes: "installed", providers: [typescript({ tsconfig: "tsconfig.json", globs: ["src/**/*.ts"] })] });
    const result = partial.query().files("src/b.ts").expect(0);
    expect([result.count, result.ok, result.limits.map(({ kind, location }) => [kind, location?.file])])
      .toEqual([0, false, [["uncaptured", "src/b.ts"]]]);
  });

  it("keeps Rust declaration counts uncertain across parse failures but certain in the excluded file scope", async () => {
    const parser = await loadParser();
    const partial = openEngine(snapshotFromFiles({
      "Cargo.toml": "[package]\nname = 'review'\nversion = '0.1.0'\n",
      "src/lib.rs": "pub mod good; pub mod broken;",
      "src/good.rs": "pub fn f() {}",
      "src/broken.rs": "pub fn f( {",
    }), { providers: [rust({ parser })] });
    const global = partial.query().declarations({ name: "f" }).expect(1);
    const goodOnly = partial.query().files("src/good.rs").declarations({ name: "f" }).expect(1);
    expect([global.count, global.ok, global.limits.some(({ kind, location }) => kind === "parse-error" && location?.file === "src/broken.rs")])
      .toEqual([1, false, true]);
    expect([goodOnly.count, goodOnly.ok, goodOnly.limits]).toEqual([1, true, []]);
    expect(() => partial.query().declarations({ name: "f" }).one()).toThrow(/parse error|parse errors/iu);
  });

  it("carries known and inventoried import endpoints through forward traversal", () => {
    const open = (snapshot: ReturnType<typeof createSnapshot>) => openEngine(snapshot, {
      providers: [typescript({ tsconfig: "tsconfig.json", globs: ["src/**/*.ts"] })],
    });
    const capturedTarget = open(createSnapshot({
      files: {
        "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: "." } }),
        "src/a.ts": "import { f } from '../shared/b'; export function call() { f(); }",
        "shared/b.ts": "export function f() {}",
      }, label: "out-of-scope", source: "memory",
    }));
    const callTargets = capturedTarget.query().sites({ kind: "call", target: { name: "f" } }).targets().expect(0);
    expect(callTargets.ok).toBe(false);
    expect(callTargets.limits.map(({ kind, targetFile }) => [kind, targetFile]))
      .toEqual(expect.arrayContaining([["uncaptured", "shared/b.ts"]]));

    const omittedTarget = open(createSnapshot({
      files: { "tsconfig.json": "{}", "src/a.ts": "import { f } from './b'; export const call = f;" },
      label: "omitted-endpoint", source: "memory", uncaptured: [{ kind: "file", path: "src/b.ts", reason: "too-large" }],
    }));
    const imports = omittedTarget.query().files("src/a.ts").imports().expect(0);
    expect([imports.ok, imports.limits.map(({ kind, targetFile }) => [kind, targetFile])])
      .toEqual([false, [["uncaptured", "src/b.ts"]]]);
  });

  it("keeps mapped TypeScript omissions uncertain when the alias target is inventoried", () => {
    const engine = openEngine(createSnapshot({
      files: {
        "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@b": ["src/absent", "src/b"] } } }),
        "src/a.ts": "import { f } from '@b'; export const call = f;",
      }, label: "omitted-path-alias", source: "memory",
      uncaptured: [{ kind: "file", path: "src/b.ts", reason: "too-large" }],
    }), { providers: [typescript({ tsconfig: "tsconfig.json", globs: ["src/**/*.ts"] })] });
    const result = engine.query().files("src/a.ts").imports().expect(0);
    expect([result.count, result.ok, result.limits.map(({ kind, targetFile }) => [kind, targetFile])])
      .toEqual([0, false, [["uncaptured", "src/b.ts"]]]);
  });

  it("preserves NodeNext extension-sensitive ESM resolution", () => {
    const engine = openEngine(createSnapshot({
      files: {
        "package.json": JSON.stringify({ type: "module" }),
        "tsconfig.json": JSON.stringify({ compilerOptions: {
          module: "NodeNext", moduleResolution: "NodeNext",
        } }),
        "src/a.mts": "import { value } from \"./value.js\"; import \"./value\"; export { value };",
        "src/value.ts": "export const value = 1;",
      }, label: "nodenext-omitted-alias", source: "memory",
    }), { providers: [typescript({ tsconfig: "tsconfig.json", globs: ["src/**/*.ts", "src/**/*.mts"] })] });
    const query = engine.query().files("src/a.mts").imports();
    const imports = query.all();
    expect(imports.items.map(({ location }) => location.file)).toEqual(["src/value.ts"]);
    expect(imports.limits.map(({ kind }) => kind)).toContain("unresolved-import");
  });

  it("narrows provider-local completeness without dropping unresolved traversal endpoints", () => {
    const filtered = openEngine(snapshotFromFiles({ "tsconfig.json": "{}", "src/a.ts": "export function f() {}" }), {
      providers: [typescript({ tsconfig: "tsconfig.json" }), unavailable("rust", "no parser")],
    });
    const selected = filtered.query().declarations({ name: "f" }).provider("typescript").expect(1);
    expect([selected.count, selected.ok, selected.limits]).toEqual([1, true, []]);

    const endpoint = openEngine(createSnapshot({
      files: { "tsconfig.json": "{}", "src/a.ts": "import { f } from '../shared/b'; export function call() { f(); }", "shared/b.ts": "export function f() {}" },
      label: "filtered-endpoint", source: "memory",
    }), { dependencyTypes: "installed", providers: [typescript({ tsconfig: "tsconfig.json", globs: ["src/**/*.ts"] })] });
    expect(endpoint.query().files("src/a.ts").imports().provider("typescript").expect(0).ok).toBe(false);
  });

  it("keeps capture gaps with their provider population", async () => {
    const parser = await loadParser();
    const partial = openEngine(createSnapshot({
      files: { "tsconfig.json": "{}", "src/a.ts": "export function f() {}" }, label: "rust-only-gap", source: "memory",
      uncaptured: [{ kind: "file", path: "src/omitted.rs", reason: "too-large" }],
    }), { providers: [typescript({ tsconfig: "tsconfig.json" }), rust({ parser })] });
    const ts = partial.query().declarations({ name: "f" }).provider("typescript").expect(1);
    const rustGap = partial.query().files("src/omitted.rs").expect(0);
    expect([ts.ok, ts.limits]).toEqual([true, []]);
    expect([rustGap.ok, rustGap.limits.map(({ location }) => location?.file)]).toEqual([false, ["src/omitted.rs"]]);
  });

  it("preserves type-only classification and limits only the matching import step", () => {
    const engine = openEngine(createSnapshot({
      files: { "tsconfig.json": "{}", "src/a.ts": "import type { B } from './b'; export const a = 1;" },
      label: "missing-type-import", source: "memory", uncaptured: [{ kind: "file", path: "src/b.ts", reason: "too-large" }],
    }), { providers: [typescript({ tsconfig: "tsconfig.json", globs: ["src/**/*.ts"] })] });
    const typeOnly = engine.query().files("src/a.ts").imports({ typeOnly: true }).expect(0);
    const runtime = engine.query().files("src/a.ts").imports({ typeOnly: false }).expect(0);
    expect([typeOnly.ok, typeOnly.limits.map(({ typeOnly: value }) => value)]).toEqual([false, [true]]);
    expect([runtime.ok, runtime.limits]).toEqual([true, []]);
  });

  it("matches symbol endpoint gaps to the selected call site", () => {
    const engine = openEngine(createSnapshot({
      files: {
        "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: "." } }),
        "src/a.ts": "import { f } from '../shared/b'; function present() {} export function good() { present(); } export function unrelated() { f(); }",
        "shared/b.ts": "export function f() {}",
      }, label: "unrelated-symbol-gap", source: "memory",
    }), { dependencyTypes: "installed", providers: [typescript({ tsconfig: "tsconfig.json", globs: ["src/**/*.ts"] })] });
    const good = engine.query().files("src/a.ts").declarations({ name: "good" }).sites({ kind: "call" }).targets().expect(1);
    const unrelated = engine.query().files("src/a.ts").declarations({ name: "unrelated" }).sites({ kind: "call" }).targets().expect(0);
    expect([good.ok, good.count, good.limits]).toEqual([true, 1, []]);
    expect([unrelated.ok, unrelated.limits.map(({ targetFile }) => targetFile)]).toEqual([false, ["shared/b.ts"]]);
  });

  it("limits Rust dependency queries on missing Cargo metadata without tainting local declarations", async () => {
    const parser = await loadParser();
    const partial = openEngine(createSnapshot({
      files: { "src/lib.rs": "pub fn f() {}" }, label: "missing-cargo", source: "memory",
      uncaptured: [{ kind: "file", path: "Cargo.toml", reason: "too-large" }],
    }), { providers: [rust({ parser })] });
    const local = partial.query().files("src/lib.rs").declarations({ name: "f" }).expect(1);
    const dependencies = partial.query().files("src/lib.rs").dependencies().expect(0);
    expect([local.count, local.ok, local.limits]).toEqual([1, true, []]);
    expect([dependencies.count, dependencies.ok, dependencies.limits.map(({ kind }) => kind)])
      .toEqual([0, false, ["not-collected"]]);
  });

  it("keeps missing manifest limits relevant to crate-scoped file queries", async () => {
    const parser = await loadParser();
    for (const snapshot of [
      createSnapshot({
        files: { "src/lib.rs": "pub fn f() {}" }, label: "missing-root-manifest", source: "memory",
        uncaptured: [{ kind: "file", path: "Cargo.toml", reason: "too-large" }],
      }),
      createSnapshot({
        files: { "Cargo.toml": "[workspace]\nmembers = ['crates/a']\n", "crates/a/src/lib.rs": "pub fn f() {}" },
        label: "missing-member-manifest", source: "memory",
        uncaptured: [{ kind: "file", path: "crates/a/Cargo.toml", reason: "too-large" }],
      }),
    ]) {
      const result = openEngine(snapshot, { providers: [rust({ parser })] }).query().files({ crate: "a" }).expect(0);
      expect([result.ok, result.limits.some(({ location }) => location?.file.endsWith("Cargo.toml"))]).toEqual([false, true]);
    }
  });

  it("scopes Rust parse failures to the malformed file and broad declaration population", async () => {
    const parser = await loadParser();
    const partial = openEngine(snapshotFromFiles({
      "Cargo.toml": "[package]\nname = 'review'\nversion = '0.1.0'\n",
      "src/lib.rs": "pub mod bad; pub mod good; pub fn present() {}",
      "src/bad.rs": "pub fn broken( {",
      "src/good.rs": "pub fn good() {}",
    }), { providers: [rust({ parser })] });
    const exactFile = partial.query().files("src/good.rs").expect(1);
    const brokenFile = partial.query().files("src/bad.rs").expect(1);
    const brokenDeclarations = partial.query().files("src/bad.rs").declarations({ name: "broken" }).expect(0);
    const broad = partial.query().files("src/**").declarations({ name: "present" }).expect(1);
    expect([exactFile.ok, brokenFile.ok, brokenDeclarations.ok, broad.ok]).toEqual([true, true, false, false]);
  });

  it("scopes a missing Rust module to its target and the unresolved import", async () => {
    const parser = await loadParser();
    const partial = openEngine(snapshotFromFiles({
      "Cargo.toml": "[package]\nname = 'review'\nversion = '0.1.0'\n",
      "src/lib.rs": "pub mod missing; pub use missing::present; pub fn local() {}",
    }), { providers: [rust({ parser })] });
    const rootFile = partial.query().files("src/lib.rs").expect(1);
    const local = partial.query().files("src/lib.rs").declarations({ name: "local" }).expect(1);
    const imported = partial.query().files("src/lib.rs").imports().expect(0);
    const broad = partial.query().files("src/**").declarations({ name: "local" }).expect(1);
    expect([rootFile.ok, local.ok, imported.ok, broad.ok]).toEqual([true, true, false, false]);
    expect(imported.limits.map(({ kind, location }) => [kind, location?.file]))
      .toEqual(expect.arrayContaining([["unresolved-use", "src/lib.rs"]]));
  });

  it("keeps distinct missing Rust children uncertain while accepting the directory module layout", async () => {
    const parser = await loadParser();
    const partial = openEngine(snapshotFromFiles({
      "Cargo.toml": "[package]\nname = 'review'\nversion = '0.1.0'\n",
      "src/lib.rs": "pub mod first; pub mod nested { pub mod deep; } pub mod group; use crate::first::item; use crate::nested::deep::item; pub fn local() {}",
      "src/group/mod.rs": "pub fn from_group() {}",
    }), { providers: [rust({ parser })] });
    const root = partial.query().files("src/lib.rs").expect(1);
    const directoryModule = partial.query().files("src/group/mod.rs").expect(1);
    const imports = partial.query().files("src/lib.rs").imports().expect(0);
    const broad = partial.query().files("src/**").declarations({ name: "local" }).expect(1);
    expect([root.ok, directoryModule.ok, imports.count, imports.ok, broad.ok]).toEqual([true, true, 0, false, false]);
    expect(broad.limits.filter(({ kind }) => kind === "parse-error").map(({ targetFile }) => targetFile).sort())
      .toEqual(["src/first.rs", "src/nested/deep.rs"]);
  });

  it("drops unrelated Rust parse limits after a TypeScript provider filter", async () => {
    const parser = await loadParser();
    const partial = openEngine(snapshotFromFiles({
      "Cargo.toml": "[package]\nname = 'review'\nversion = '0.1.0'\n",
      "tsconfig.json": "{}",
      "src/a.ts": "export function present() {}",
      "src/lib.rs": "pub mod bad;",
      "src/bad.rs": "pub fn broken( {",
    }), { providers: [typescript({ tsconfig: "tsconfig.json" }), rust({ parser })] });
    const selected = partial.query().declarations({ name: "present" }).provider("typescript").expect(1);
    expect([selected.count, selected.ok, selected.limits]).toEqual([1, true, []]);
  });

  it("applies excluded-directory rules identically to literal glob roots across collection and inventory", () => {
    const snapshot = createSnapshot({
      files: { "dist/a.ts": "export const a = 1;", "dist/a.yaml": "a: 1\n", "tsconfig.json": "{}" },
      label: "excluded-root", source: "memory",
      uncaptured: [{ kind: "file", path: "dist/b.ts", reason: "too-large" }, { kind: "file", path: "dist/b.yaml", reason: "too-large" }],
    });
    const excluded = openEngine(snapshot, { cache: false, providers: [
      typescript({ tsconfig: "tsconfig.json", globs: ["dist/**/*.ts"], excludedDirectories: ["dist"] }),
      yaml({ globs: ["dist/**/*.yaml"], excludedDirectories: ["dist"] }),
    ] });
    for (const pattern of ["dist/**/*.ts", "dist/b.ts", "dist/**/*.yaml", "dist/b.yaml"]) {
      const result = excluded.query().files(pattern).expect(0);
      expect([pattern, result.count, result.ok, result.limits]).toEqual([pattern, 0, true, []]);
    }
    const included = openEngine(snapshot, { cache: false, providers: [
      typescript({ tsconfig: "tsconfig.json", globs: ["dist/**/*.ts"], excludedDirectories: [] }),
      yaml({ globs: ["dist/**/*.yaml"], excludedDirectories: [] }),
    ] });
    const ts = included.query().files("dist/**/*.ts").expect(1);
    const ym = included.query().files("dist/**/*.yaml").expect(1);
    expect([ts.count, ts.ok, ts.limits.map(({ location }) => location?.file)]).toEqual([1, false, ["dist/b.ts"]]);
    expect([ym.count, ym.ok, ym.limits.map(({ location }) => location?.file)]).toEqual([1, false, ["dist/b.yaml"]]);
  });
});
