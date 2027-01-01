import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "@jest/globals";

import { isSourceFile } from "../core";
import { languageForPath, openEngine, typescript, type Step } from "../engine";
import { createSnapshot, snapshotFromFiles } from "../snapshot";

import { parseFlags } from "./args";
import { openInput, providersFor } from "./input";

describe("CLI registry-driven provider selection", () => {
  it("loads Python, Go, and Ruby providers and marks text-only languages without a grammar as not-collected", async () => {
    const snapshot = createSnapshot({
      files: {
        "src/Main.java": "class Main {}\n",
        "src/app.go": "package main\nfunc GoFn() {}\n",
        "src/app.py": "def run(): return 1\n",
        "src/app.rb": "def greet; 1; end\n",
        "src/ok.ts": "export const ok = 1;\n",
        "tsconfig.json": JSON.stringify({ compilerOptions: { noLib: true } }),
      },
      label: "mixed",
      source: "memory",
      uncaptured: [{ kind: "file", path: "src/extra.cpp", reason: "not-selected" }],
    });
    const providers = await providersFor(snapshot, "tsconfig.json");
    const engine = openEngine(snapshot, { cache: false, providers });

    expect(engine.query().files("**/*.ts").declarations({ name: "ok" }).expect(1).ok).toBe(true);
    expect(engine.query().files("**/*.py").declarations({ name: "run" }).expect(1).ok).toBe(true);
    expect(engine.query().files("**/*.go").declarations({ name: "GoFn" }).expect(1).ok).toBe(true);
    expect(engine.query().files("**/*.rb").declarations({ name: "greet" }).expect(1).ok).toBe(true);

    const javaResult = engine.query().files("**/*.java").declarations().expect(0);
    expect(javaResult.ok).toBe(false);
    expect(javaResult.limits.length).toBeGreaterThan(0);
    expect(javaResult.limits.every(({ kind, provider }) => kind === "not-collected" && provider === "java")).toBe(true);
    expect(javaResult.limits.some(({ detail }) => detail === "Java files exist but no grammar is installed")).toBe(true);

    const cppResult = engine.query().files("**/*.cpp").declarations().expect(0);
    expect([cppResult.ok, cppResult.limits.every(({ kind, provider }) => kind === "not-collected" && provider === "cpp")]).toEqual([false, true]);
  });

  it("captures listed languages from directories without silent zero", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "cli-input-"));
    try {
      mkdirSync(path.join(dir, "src"));
      writeFileSync(path.join(dir, "src/app.py"), "def greet(): return 'hi'\n");
      writeFileSync(path.join(dir, "src/app.go"), "package main\nfunc Ping() {}\n");
      writeFileSync(path.join(dir, "src/app.rb"), "def pong; 1; end\n");
      writeFileSync(path.join(dir, "src/Main.java"), "class Main {}\n");

      const { engine } = await openInput(parseFlags(["--dir", dir], ["--dir"], []));
      expect(engine.query().files("src/app.py").declarations({ name: "greet" }).expect(1).ok).toBe(true);
      expect(engine.query().files("src/app.go").declarations({ name: "Ping" }).expect(1).ok).toBe(true);
      expect(engine.query().files("src/app.rb").declarations({ name: "pong" }).expect(1).ok).toBe(true);
      const javaResult = engine.query().files("src/Main.java").declarations().expect(0);
      expect([javaResult.ok, javaResult.limits.some(({ kind }) => kind === "not-collected")]).toEqual([false, true]);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it("emits not-collected instead of crashing when TypeScript tsconfig is missing alongside tree-sitter languages", async () => {
    const snapshot = snapshotFromFiles({ "src/app.rb": "def greet; 1; end\n", "src/ok.ts": "export const ok = 1;\n" });
    const providers = await providersFor(snapshot, "tsconfig.json");
    const engine = openEngine(snapshot, { cache: false, providers });
    expect(engine.query().files("**/*.rb").declarations({ name: "greet" }).expect(1).ok).toBe(true);
    const tsResult = engine.query().files("**/*.ts").declarations().expect(0);
    expect([tsResult.ok, tsResult.limits.every(({ kind }) => kind === "not-collected")]).toEqual([false, true]);
    expect(providers.map(({ name }) => name)).toEqual(["typescript", "ruby"]);
  });

  it("applies case-insensitive extension matching for exact uppercase paths like HI.JAVA alongside .R and .WGSL", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "cli-input-upper-"));
    try {
      writeFileSync(path.join(dir, "HI.JAVA"), "class Hi {}\n");
      writeFileSync(path.join(dir, "script.R"), "x <- 1\n");
      writeFileSync(path.join(dir, "shader.WGSL"), "fn helper() {}\n");

      const { engine } = await openInput(parseFlags(["--dir", dir], ["--dir"], []));

      const javaResult = engine.query().files("HI.JAVA").declarations().expect(0);
      expect(javaResult.ok).toBe(false);
      expect(javaResult.limits.length).toBeGreaterThan(0);
      expect(javaResult.limits.every(({ kind, provider }) => kind === "not-collected" && provider === "java")).toBe(true);

      const rResult = engine.query().files("script.R").declarations().expect(0);
      expect(rResult.ok).toBe(false);
      expect(rResult.limits.length).toBeGreaterThan(0);
      expect(rResult.limits.every(({ kind, provider }) => kind === "not-collected" && provider === "r")).toBe(true);

      const wgslResult = engine.query().files("shader.WGSL").declarations({ name: "helper" }).expect(1);
      expect(wgslResult.ok).toBe(true);
      expect(isSourceFile("src/worker/run.MTS")).toBe(false);
      expect(isSourceFile("src/worker/run.mts")).toBe(true);
      expect(languageForPath("worker.MTS")).toBeUndefined();
      expect(languageForPath("worker.mts")?.id).toBe("typescript");
      expect(languageForPath("widget.D.ts")?.id).toBe("typescript");
      expect(languageForPath("HI.JAVA")?.id).toBe("java");
      expect(languageForPath("script.R")?.id).toBe("r");
      expect(languageForPath("shader.WGSL")?.id).toBe("wgsl");
      expect(languageForPath("app.PY")?.id).toBe("python");
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it("collects widget.D.ts as TypeScript source and keeps literal file queries exact-case for app.PY", async () => {
    const tsSnap = createSnapshot({
      files: {
        "tsconfig.json": JSON.stringify({ compilerOptions: { noLib: true } }),
        "widget.D.ts": "export function render() { return 1; }\n",
      },
      label: "widget-case",
      source: "memory",
    });
    const tsEngine = openEngine(tsSnap, { cache: false, providers: [typescript({ tsconfig: "tsconfig.json" })] });
    const tsResult = tsEngine.query().files("widget.D.ts").declarations({ name: "render" }).all();
    expect(tsResult.items.map(({ name }) => name)).toEqual(["render"]);
    expect(tsResult.limits).toEqual([]);

    const pyDir = mkdtempSync(path.join(os.tmpdir(), "cli-input-py-"));
    try {
      writeFileSync(path.join(pyDir, "app.PY"), "def run(): return 1\n");
      const { engine: pyEngine } = await openInput(parseFlags(["--dir", pyDir], ["--dir"], []));
      expect(pyEngine.query().files("app.py").declarations().all().items).toEqual([]);
      expect(pyEngine.query().files("app.PY").declarations().all().items.map(({ name }) => name)).toEqual(["run"]);
    } finally {
      rmSync(pyDir, { force: true, recursive: true });
    }
  });

  it("preserves step ordering when a provider filter follows limit", async () => {
    const snapshot = snapshotFromFiles({
      "src/a.go": "package main\nfunc First() {}\n",
      "src/z.py": "def last(): return 1\n",
    });
    const orderedSteps: readonly Step[] = [["files"], ["limit", 1], ["provider", "python"]];
    const fullProviders = await providersFor(snapshot, "tsconfig.json");
    const cliProviders = await providersFor(snapshot, "tsconfig.json", orderedSteps);
    const fullResult = openEngine(snapshot, { cache: false, providers: fullProviders }).fromJSON(orderedSteps).all();
    const cliResult = openEngine(snapshot, { cache: false, providers: cliProviders }).fromJSON(orderedSteps).all();
    expect(cliResult.items).toEqual(fullResult.items);
    expect(cliResult.items).toEqual([]);
    expect(cliResult.limits).toEqual(fullResult.limits);

    const prunableSteps: readonly Step[] = [["files"], ["declarations", { name: "last" }], ["provider", "python"]];
    const prunedProviders = await providersFor(snapshot, "tsconfig.json", prunableSteps);
    expect(prunedProviders.map(({ name }) => name)).toEqual(["python"]);
  });

  it("keeps omitted-directory limits and CLI selection aligned for leading wildcard globs", async () => {
    const snapshot = createSnapshot({
      files: { "src/a.ts": "export const a = 1;", "src/a.py": "def run(): return 1\n", "tsconfig.json": "{}" },
      label: "omitted-vendor",
      source: "memory",
      uncaptured: [{ kind: "directory", path: "vendor", reason: "not-selected" }],
    });
    const tsEngine = openEngine(snapshot, { cache: false, providers: [typescript({ tsconfig: "tsconfig.json" })] });
    const wildcard = tsEngine.query().files("**/feature.*").expect(0);
    expect([wildcard.count, wildcard.ok, wildcard.limits.map(({ kind, pathKind, location }) => [kind, pathKind, location?.file])])
      .toEqual([0, false, [["uncaptured", "directory", "vendor"]]]);
    const disjointDir = tsEngine.query().files("src/feature.*").expect(0);
    expect([disjointDir.count, disjointDir.ok, disjointDir.limits]).toEqual([0, true, []]);
    const unprovenExtension = tsEngine.query().files("**/feature.py").expect(0);
    expect([unprovenExtension.count, unprovenExtension.ok,
      unprovenExtension.limits.map(({ kind, pathKind, location }) => [kind, pathKind, location?.file])])
      .toEqual([0, false, [["uncaptured", "directory", "vendor"]]]);

    const cliWildcard = await providersFor(snapshot, "tsconfig.json", [["files", "**/feature.*"]]);
    expect(cliWildcard.map(({ name }) => name)).toEqual(["typescript", "python"]);
    const cliDisjoint = await providersFor(snapshot, "tsconfig.json", [["files", "src/feature.ts"]]);
    expect(cliDisjoint.map(({ name }) => name)).toEqual(["typescript"]);
  });

  it("keeps omitted-directory limits and CLI selection conservative when glob overlap is uncertain", async () => {
    const snapshot = createSnapshot({
      files: { "src/a.ts": "export const a = 1;", "src/feature.test.py": "def t(): return 1\n", "tsconfig.json": "{}" },
      label: "omitted-vendor-uncertain",
      source: "memory",
      uncaptured: [{ kind: "directory", path: "vendor", reason: "not-selected" }],
    });
    const tsEngine = openEngine(snapshot, { cache: false, providers: [typescript({ tsconfig: "tsconfig.json" })] });
    const starExt = tsEngine.query().files("**/feature.test*").expect(0);
    expect([starExt.count, starExt.ok, starExt.limits.map(({ kind, pathKind, location }) => [kind, pathKind, location?.file])])
      .toEqual([0, false, [["uncaptured", "directory", "vendor"]]]);
    const disjointDir = tsEngine.query().files("src/feature.*").expect(0);
    expect([disjointDir.count, disjointDir.ok, disjointDir.limits]).toEqual([0, true, []]);
    const xOnlyEngine = openEngine(snapshot, { cache: false, providers: [typescript({ globs: ["**/x.ts"], tsconfig: "tsconfig.json" })] });
    const vendorTs = xOnlyEngine.query().files("vendor/*.ts").expect(0);
    expect([vendorTs.count, vendorTs.ok, vendorTs.limits.map(({ kind, pathKind, location }) => [kind, pathKind, location?.file])])
      .toEqual([0, false, [["uncaptured", "directory", "vendor"]]]);
    const embeddedGlob = tsEngine.query().files("pre**/x.ts").expect(0);
    expect([embeddedGlob.count, embeddedGlob.ok,
      embeddedGlob.limits.map(({ kind, pathKind, location }) => [kind, pathKind, location?.file])])
      .toEqual([0, false, [["uncaptured", "directory", "vendor"]]]);

    const cliStarExt = await providersFor(snapshot, "tsconfig.json", [["files", "**/feature.test*"]]);
    expect(cliStarExt.map(({ name }) => name)).toEqual(["typescript", "python"]);
  });

  it("keeps the full provider set when a provider filter follows an unprunable prefix", async () => {
    const snapshot = snapshotFromFiles({
      "src/a.ts": "export const a = 1;\n",
      "src/z.yaml": "z: 1\n",
    });
    const steps: readonly Step[] = [["files", "**/*.ts"], ["limit", 1], ["provider", "yaml"]];
    const fullProviders = await providersFor(snapshot, "tsconfig.json");
    const cliProviders = await providersFor(snapshot, "tsconfig.json", steps);
    const fullResult = openEngine(snapshot, { cache: false, providers: fullProviders }).fromJSON(steps).expect(0);
    const cliResult = openEngine(snapshot, { cache: false, providers: cliProviders }).fromJSON(steps).expect(0);
    expect(cliResult.count).toBe(fullResult.count);
    expect(cliResult.count).toBe(0);
    expect(cliResult.limits).toEqual(fullResult.limits);
    expect(cliResult.ok).toBe(fullResult.ok);
    expect(cliResult.ok).toBe(true);

    const rustSnap = snapshotFromFiles({
      "Cargo.toml": "[package]\nname = 'demo'\nversion = '0.1.0'\n",
      "src/lib.rs": "pub fn f() {}\n",
      "src/z.yaml": "z: 1\n",
    });
    const rustSteps: readonly Step[] = [["packages", { kind: "crate" }], ["limit", 1], ["provider", "yaml"]];
    const rustCliProviders = await providersFor(rustSnap, "tsconfig.json", rustSteps);
    expect(rustCliProviders.map(({ name }) => name)).toContain("yaml");
  });
});
