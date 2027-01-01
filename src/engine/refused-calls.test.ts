import { readFileSync } from "node:fs";

import { beforeAll, describe, expect, it } from "@jest/globals";
import { Language } from "web-tree-sitter";

import { runGate } from "../gate";
import { snapshotFromFiles } from "../snapshot";

import {
  createTreeSitterProvider, getTreeSitterTable, grammarWasmPath, loadTreeSitterLanguage, openEngine, rust, typescript,
  type Engine, type EngineProvider,
} from "./index";
import { loadParser } from "./navigation.fixture";

const pythonTable = getTreeSitterTable("python")!;
const pythonWasmPath = grammarWasmPath("python");
const loadFromDisk = (wasmPath: string) => Language.load(readFileSync(wasmPath));
let pythonProvider: EngineProvider;
let rustParser: Awaited<ReturnType<typeof loadParser>>;

beforeAll(async () => {
  pythonProvider = createTreeSitterProvider(pythonTable, {
    runtime: await loadTreeSitterLanguage(pythonTable, { loadLanguage: loadFromDisk, wasmPath: pythonWasmPath }),
  });
  rustParser = await loadParser();
});

const pythonEngine = (files: Readonly<Record<string, string>>): Engine =>
  openEngine(snapshotFromFiles(files), { cache: false, providers: [pythonProvider] });

const rustEngine = (source: string): Engine =>
  openEngine(snapshotFromFiles({ "src/lib.rs": source }), { cache: false, providers: [rust({ parser: rustParser })] });

const targetCalls = (engine: Engine, file: string, name = "create_pipeline") =>
  engine.query().files(file).sites({ kind: "call", target: { name } }).expect(0);

describe("refused Python calls keep query results incomplete", () => {
  it("reports a local alias and makes gate evidence incomplete", () => {
    const engine = pythonEngine({ "app.py": "def create_pipeline():\n    pass\ndef draw():\n    build = create_pipeline\n    for _ in range(2):\n        build()\n" });
    const result = targetCalls(engine, "app.py");
    expect([result.count, result.ok, result.limits.map(({ kind }) => kind)]).toEqual([0, false, ["unresolved-call"]]);
    expect(result.limits[0]).toMatchObject({ location: { file: "app.py", line: 6, column: 9 }, provider: "python" });
    expect(result.limits[0]?.detail).toContain("app.py:6:9 build() (dynamic)");
    const census = runGate(engine, {
      rules: [{ id: "python-call-check", scope: (query) => query.files("app.py").declarations({ name: "draw" }), minPopulation: 1,
        check: (_subjects, view) => { view.query().files("app.py").sites({ kind: "call", target: { name: "create_pipeline" } }).all(); return []; } }],
      gating: ["python-call-check"], failOn: { incomplete: true },
    });
    expect([census.rules[0]?.flag, census.rules[0]?.incomplete.evidence]).toEqual(["incomplete", true]);
  });

  it("keeps reassigned names unresolved for a target-filtered call", () => {
    const engine = pythonEngine({ "app.py": "def create_pipeline():\n    pass\ndef other():\n    pass\nstep = other\nstep = create_pipeline\ndef draw():\n    step()\n" });
    const result = targetCalls(engine, "app.py");
    expect([result.count, result.ok, result.limits.map(({ kind }) => kind)]).toEqual([0, false, ["unresolved-call"]]);
  });

  it("leaves resolved and builtin calls complete", () => {
    const clean = pythonEngine({ "app.py": "def helper():\n    pass\ndef draw():\n    helper()\n    print('ready')\n" });
    const empty = targetCalls(clean, "app.py");
    const direct = pythonEngine({ "app.py": "def create_pipeline():\n    pass\ndef draw():\n    create_pipeline()\n" })
      .query().files("app.py").sites({ kind: "call", target: { name: "create_pipeline" } }).expect(1);
    expect([empty.count, empty.ok, empty.limits]).toEqual([0, true, []]);
    expect([direct.count, direct.ok, direct.limits]).toEqual([1, true, []]);
  });

  it("does not import refused calls from another file into a clean file scope", () => {
    const engine = pythonEngine({
      "dirty.py": "def create_pipeline():\n    pass\ndef draw():\n    build = create_pipeline\n    build()\n",
      "clean.py": "def draw():\n    print('ready')\n",
    });
    const clean = targetCalls(engine, "clean.py");
    expect([clean.count, clean.ok, clean.limits]).toEqual([0, true, []]);
  });

  it("keeps reverse caller queries incomplete when aliases are refused", () => {
    const engine = pythonEngine({ "app.py": "def create_pipeline():\n    pass\ndef draw():\n    build = create_pipeline\n    build()\n" });
    const result = engine.query().declarations({ name: "create_pipeline" }).sources({ kind: "calls" }).expect(0);
    expect([result.count, result.ok, result.limits.map(({ kind }) => kind)]).toEqual([0, false, ["unresolved-call"]]);
  });

  it("scopes named refusals to the queried callee while leaving dynamic refusals blocking", () => {
    const engine = pythonEngine({
      "app.py": [
        "def score(): pass", "def caller(): score()", "def unrelated(): missing()",
        "def dynamic(fn): fn()", "def dispatch(self): self.score()",
      ].join("\n"),
    });
    const reverse = engine.query().declarations({ name: "score" }).sources({ kind: "calls" }).expect(1);
    const target = engine.query().files("app.py").sites({ kind: "call", target: { name: "score" } }).all();
    const named = engine.graph.relations(["calls"]).find(({ attrs }) => attrs?.reason === "unresolved" && attrs.calleeName === "missing");
    const dispatch = engine.graph.relations(["calls"]).find(({ attrs }) => attrs?.reason === "dispatch");
    const dynamic = engine.graph.relations(["calls"]).find(({ attrs }) => attrs?.reason === "dynamic");
    expect([reverse.count, reverse.ok]).toEqual([1, false]);
    expect(reverse.limits[0]?.detail).toContain("dispatch 1, dynamic 1");
    expect(reverse.limits[0]?.detail).not.toContain("missing()");
    expect(target.limits[0]?.detail).toContain("dispatch 1, dynamic 1");
    expect(named?.attrs?.calleeName).toBe("missing");
    expect(dispatch?.attrs?.calleeName).toBe("score");
    expect(dynamic?.attrs?.calleeName).toBeUndefined();
  });

  it("keeps ambiguous imported aliases blocking reverse caller queries", () => {
    const engine = pythonEngine({
      "library.py": "def create_pipeline(): pass\n",
      "other.py": "def other(): pass\n",
      "app.py": [
        "from library import create_pipeline as build", "from other import other as build", "build()",
      ].join("\n"),
    });
    const declarations = engine.query().declarations({ name: "create_pipeline" }).all();
    const callers = engine.query().declarations({ name: "create_pipeline" }).sources({ kind: "calls" }).expect(0);
    expect(declarations.items.map(({ name }) => name)).toEqual(["create_pipeline"]);
    expect([callers.count, callers.ok]).toEqual([0, false]);
    expect(callers.limits[0]?.detail).toContain("ambiguous 1");
  });
});

describe("Rust dispatch names only prove method-syntax targets", () => {
  it("keeps same-name method dispatch incomplete", () => {
    const engine = rustEngine("struct Device;\nimpl Device { fn create_pipeline(&self) {} fn draw(device: &Device) { device.create_pipeline(); } }\n");
    const result = targetCalls(engine, "src/lib.rs");
    const refused = engine.graph.relations(["calls"]).find(({ attrs }) => attrs?.reason === "dispatch");
    expect([result.count, result.ok, result.limits.map(({ kind }) => kind)]).toEqual([0, false, ["unresolved-call"]]);
    expect(refused?.attrs?.calleeName).toBe("create_pipeline");
  });

  it("does not infer the field name through a parenthesized call", () => {
    const engine = rustEngine("struct Device { f: fn() }\nimpl Device { fn draw(&self) { (self.f)(); } }\n");
    const result = targetCalls(engine, "src/lib.rs");
    const refused = engine.graph.relations(["calls"]).find(({ attrs }) => attrs?.reason === "dispatch");
    expect([result.count, result.ok, result.limits.map(({ kind }) => kind)]).toEqual([0, false, ["unresolved-call"]]);
    expect(refused?.attrs?.calleeName).toBeUndefined();
  });

  it("keeps clean target and reverse caller queries complete", () => {
    const engine = rustEngine("fn create_pipeline() {}\nfn draw() { create_pipeline(); }\n");
    const byTarget = engine.query().files("src/lib.rs").sites({ kind: "call", target: { name: "create_pipeline" } }).expect(1);
    const callers = engine.query().files("src/lib.rs").declarations({ name: "create_pipeline" }).sources({ kind: "calls" }).expect(1);
    expect([byTarget.count, byTarget.ok, byTarget.limits]).toEqual([1, true, []]);
    expect([callers.count, callers.ok, callers.limits]).toEqual([1, true, []]);
  });
});

describe("exported declaration filters", () => {
  it("filters Python exports alongside TypeScript and Rust", () => {
    const mixed = openEngine(snapshotFromFiles({
      "tsconfig.json": "{}", "visible.ts": "export function visible() {}\nfunction hidden() {}\n",
      "app.py": "def visible(): pass\ndef _hidden(): pass\n",
    }), { cache: false, providers: [pythonProvider, typescript({ tsconfig: "tsconfig.json" })] });
    for (const exported of [true, false]) {
      const result = mixed.query().declarations({ exported }).all();
      expect(result.limits.some(({ provider }) => provider === "python")).toBe(false);
      expect(result.limits.some(({ provider }) => provider === "typescript")).toBe(false);
      expect(result.items.filter(({ provider }) => provider === "typescript").map(({ name }) => name))
        .toEqual([exported ? "visible" : "hidden"]);
      expect(result.items.filter(({ provider }) => provider === "python").map(({ name }) => name))
        .toEqual([exported ? "visible" : "_hidden"]);
    }
    const rust = rustEngine("pub fn visible() {}\nfn hidden() {}\n");
    for (const exported of [true, false]) {
      const result = rust.query().declarations({ exported }).all();
      expect(result.items.map(({ name }) => name)).toEqual([exported ? "visible" : "hidden"]);
      expect(result.limits.some(({ kind, provider }) => kind === "not-collected" && provider === "rust")).toBe(false);
    }
  });
});
