import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "@jest/globals";
import { Language } from "web-tree-sitter";

import { openEngine, readLimits } from "../../engine";
import { snapshotFromFiles } from "../../snapshot";
import type { Entity, Relation } from "../../engine/schema";
import {
  createTreeSitterProvider, grammarWasmPath, GO_TREE_SITTER_TABLE, loadTreeSitterLanguage,
  PYTHON_TREE_SITTER_TABLE as PYTHON_TABLE, RUBY_TREE_SITTER_TABLE,
} from "../index";
import type { TreeSitterLanguageRuntime, TreeSitterTableRow } from "../types";

let pythonRuntime: TreeSitterLanguageRuntime;
let goRuntime: TreeSitterLanguageRuntime;
let rubyRuntime: TreeSitterLanguageRuntime;

const loadFromDisk = (wasmPath: string) => Language.load(readFileSync(wasmPath));
const loadRuntime = (table: TreeSitterTableRow) => loadTreeSitterLanguage(table, {
  loadLanguage: loadFromDisk, wasmPath: grammarWasmPath(table.language.id),
});

beforeAll(async () => {
  [pythonRuntime, goRuntime, rubyRuntime] = await Promise.all([
    loadRuntime(PYTHON_TABLE), loadRuntime(GO_TREE_SITTER_TABLE), loadRuntime(RUBY_TREE_SITTER_TABLE),
  ]);
});

const openPython = (files: Readonly<Record<string, string>>) => openEngine(snapshotFromFiles(files), {
  providers: [createTreeSitterProvider(PYTHON_TABLE, { runtime: pythonRuntime })],
});

const siteFor = (engine: ReturnType<typeof openPython>, file: string, subkind: string, text: string): Entity | undefined =>
  engine.graph.entities("site").find((site) =>
    site.provider === "python" && site.subkind === subkind && site.location.file === file && site.text === text);

const relationFor = (
  engine: ReturnType<typeof openPython>, file: string, subkind: string, text: string, kind: "calls" | "imports",
): Relation | undefined => {
  const site = siteFor(engine, file, subkind, text);
  return engine.graph.relations([kind]).find((relation) => relation.provider === "python" && relation.from === site?.id);
};

const callFor = (engine: ReturnType<typeof openPython>, file: string, text: string): Relation | undefined =>
  relationFor(engine, file, "call", text, "calls");

const declarationId = (engine: ReturnType<typeof openPython>, file: string, name: string): string => {
  const declaration = engine.graph.entities("declaration").find((entity) =>
    entity.provider === "python" && entity.location.file === file && entity.name === name);
  if (declaration === undefined) throw new Error(`Missing Python declaration ${file}#${name}`);
  return declaration.id;
};

const expectCallTo = (
  engine: ReturnType<typeof openPython>, file: string, text: string, targetFile: string, targetName: string,
): void => {
  expect(callFor(engine, file, text)).toMatchObject({
    attrs: { targetFile, targetName }, resolved: true, to: declarationId(engine, targetFile, targetName),
  });
};

const fixture = {
  "main.py": [
    "from reexport import binding_trial as trial", "trial()", "import a.b", "import a.b as m", "a.b.dotted()", "m.dotted()",
    "import pkg.codec", "pkg.codec.encode()", "from external_lib import external_fn", "external_fn()", "import requests", "requests.get()",
    "def local_fn(): pass", "class LocalClass: pass", "local_fn()", "LocalClass()",
    "from reexport import binding_trial as class_trial", "class BeforeStar:", "    class_trial()",
    "def method_calls(self, cls, obj):", "    self.m()", "    cls.m()", "    obj.m()",
    "def governs(path): pass", "def scan():", "    any(governs(path) for _, governs in SEMANTIC_RULES)",
    "def dynamic_calls(handlers, k):", "    handlers[k]()", "    foo().bar()",
    "if TYPE_CHECKING:", "    def cond(): pass", "cond()", "def changed(): pass", "changed = replacement", "changed()",
    "from star_source import *", "star_fn()", "def conflict(): pass", "def conflict(): pass", "conflict()",
    "from rules import check", "check()",
  ].join("\n"),
  "a/b.py": "def dotted(): pass\n",
  "builtins.py": "len([])\n",
  "pkg/codec.py": "def encode(): pass\n",
  "reexport/__init__.py": "from .primitives import binding_trial\n",
  "reexport/primitives/__init__.py": "from .cues import binding_trial\n",
  "reexport/primitives/cues.py": "def binding_trial(): pass\n",
  "reexport/sub/__init__.py": "",
  "reexport/sub/child.py": [
    "from . import sibling, other", "from .. import parent", "sibling.relative_dot()", "other.relative_other()", "parent.relative_parent()",
  ].join("\n"),
  "reexport/sub/sibling.py": "def relative_dot(): pass\n",
  "reexport/sub/other.py": "def relative_other(): pass\n",
  "reexport/parent.py": "def relative_parent(): pass\n",
  "star_source.py": "def star_fn(): pass\n",
  "tools/architecture_check/rules.py": "def check(): pass\n",
  "broken.py": "def broken(:\n",
};

describe("Python scope resolver through the tree-sitter provider", () => {
  it("joins collected sites to import and call outcomes across Python module and scope rules", () => {
    const engine = openPython(fixture);
    expectCallTo(engine, "main.py", "trial", "reexport/primitives/cues.py", "binding_trial");
    expectCallTo(engine, "main.py", "a.b.dotted", "a/b.py", "dotted");
    expectCallTo(engine, "main.py", "m.dotted", "a/b.py", "dotted");
    expectCallTo(engine, "main.py", "pkg.codec.encode", "pkg/codec.py", "encode");
    expectCallTo(engine, "main.py", "local_fn", "main.py", "local_fn");
    expectCallTo(engine, "main.py", "LocalClass", "main.py", "LocalClass");
    expectCallTo(engine, "main.py", "class_trial", "reexport/primitives/cues.py", "binding_trial");
    expectCallTo(engine, "reexport/sub/child.py", "sibling.relative_dot", "reexport/sub/sibling.py", "relative_dot");
    expectCallTo(engine, "reexport/sub/child.py", "other.relative_other", "reexport/sub/other.py", "relative_other");
    expectCallTo(engine, "reexport/sub/child.py", "parent.relative_parent", "reexport/parent.py", "relative_parent");

    for (const text of ["self.m", "cls.m", "obj.m"]) {
      expect(callFor(engine, "main.py", text)).toMatchObject({ attrs: { reason: "dispatch" }, resolved: false });
    }
    expect(callFor(engine, "main.py", "governs")).toMatchObject({ attrs: { reason: "dynamic" }, resolved: false });
    for (const text of ["handlers[k]()", "foo().bar"]) {
      expect(callFor(engine, "main.py", text)).toMatchObject({ attrs: { reason: "dynamic" }, resolved: false });
    }
    expect(callFor(engine, "builtins.py", "len")).toMatchObject({ attrs: { reason: "builtin" }, external: true, resolved: true });
    expect(relationFor(engine, "main.py", "import", "external_lib", "imports"))
      .toMatchObject({ external: true, resolved: true, toText: "external_lib" });
    expect(callFor(engine, "main.py", "external_fn")).toMatchObject({ attrs: { reason: "external" }, external: true, resolved: true });
    expect(callFor(engine, "main.py", "requests.get")).toMatchObject({ attrs: { reason: "external" }, external: true, resolved: true });
    expect(callFor(engine, "main.py", "cond")).toMatchObject({ attrs: { reason: "conditional-import" }, resolved: false });
    expect(callFor(engine, "main.py", "changed")).toMatchObject({ attrs: { reason: "reassigned" }, resolved: false });
    expect(callFor(engine, "main.py", "star_fn")).toMatchObject({ attrs: { reason: "star-import" }, resolved: false });
    expect(callFor(engine, "main.py", "conflict")).toMatchObject({ attrs: { candidateCount: 2, reason: "ambiguous" }, resolved: false });
    expect(callFor(engine, "main.py", "check")).toMatchObject({ attrs: { detail: expect.stringContaining("outside roots"), reason: "unresolved" }, resolved: false });

    const sites = engine.graph.entities("site").filter(({ provider, subkind }) => provider === "python" && ["call", "import"].includes(subkind));
    const calls = engine.graph.relations(["calls"]).filter(({ provider }) => provider === "python");
    const imports = engine.graph.relations(["imports"]).filter(({ provider }) => provider === "python");
    const sitesById = new Map(sites.map((site) => [site.id, site]));
    expect(calls).toHaveLength(sites.filter(({ subkind }) => subkind === "call").length);
    expect(imports.length).toBeGreaterThan(0);
    for (const relation of [...calls, ...imports]) {
      expect(sitesById.get(relation.from)?.location).toEqual(relation.location);
    }
    const sharedDotSite = siteFor(engine, "reexport/sub/child.py", "import", ".");
    expect(imports.filter(({ from }) => from === sharedDotSite?.id)).toHaveLength(2);
    expect(readLimits(engine, "python")).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "parse-error", location: { file: "broken.py" } }),
    ]));
    expect(engine.query().files("main.py").imports().all().limits.some(({ kind }) => kind === "not-collected")).toBe(false);
    expect(engine.query().files("main.py").sites({ kind: "call" }).targets({ kind: "calls" }).all().limits
      .some(({ kind }) => kind === "not-collected")).toBe(false);
  });

  it("uses non-package script folders for imports, aliases, re-exports, and submodules", () => {
    const engine = openPython({
      "tools/main.py": ["import sibling as first", "import sibling as second", "from bridge import run", "from package import child"].join("\n"),
      "tools/sibling.py": "def helper(): pass\n",
      "tools/bridge.py": "from sibling import helper as run\n",
      "tools/package/__init__.py": "",
      "tools/package/child.py": "",
    });
    const imports = engine.query().files("tools/main.py").imports().all();
    expect(imports.items.map(({ location }) => location.file).sort()).toEqual([
      "tools/bridge.py", "tools/package/child.py", "tools/sibling.py",
    ]);
    expect(engine.query().files("tools/main.py").sites({ kind: "import" }).targets({ kind: "imports" }).all()
      .items.map(({ location }) => location.file).sort()).toEqual([
      "tools/bridge.py", "tools/package/child.py", "tools/sibling.py",
    ]);
    expect(engine.query().files("tools/main.py").reachable().all().items.map(({ location }) => location.file).sort()).toEqual([
      "tools/bridge.py", "tools/package/child.py", "tools/sibling.py",
    ]);
    expect(engine.query().files("tools/sibling.py").importedBy().all().items.map(({ location }) => location.file).sort())
      .toEqual(["tools/bridge.py", "tools/main.py"]);
    const relations = engine.graph.relations(["imports"]).filter(({ location }) => location.file.startsWith("tools/"));
    expect(relations.every(({ attrs }) => attrs?.rootKind === "script-folder")).toBe(true);
  });

  it("keeps package-local absolute imports unresolved and exposes them to forward and reverse queries", () => {
    const engine = openPython({
      "pkg/__init__.py": "",
      "pkg/main.py": "import helper\n",
      "pkg/helper.py": "",
      "pkg/sub/main.py": "import nested_helper\n",
      "pkg/sub/nested_helper.py": "",
    });
    const forward = engine.query().files("pkg/main.py").imports().all();
    const reverse = engine.query().files("pkg/helper.py").importedBy().all();
    const nested = engine.query().files("pkg/sub/main.py").imports().all();
    expect([forward.items, reverse.items, nested.items]).toEqual([[], [], []]);
    expect([forward.limits, reverse.limits, nested.limits]).toEqual([
      expect.arrayContaining([expect.objectContaining({ kind: "unresolved-import", provider: "python" })]),
      expect.arrayContaining([expect.objectContaining({ kind: "unresolved-import", provider: "python" })]),
      expect.arrayContaining([expect.objectContaining({ kind: "unresolved-import", provider: "python" })]),
    ]);
  });

  it("leaves Go and Ruby import and call relations uncollected", () => {
    const engine = openEngine(snapshotFromFiles({
      "main.go": "package main\nfunc run() {}\n",
      "main.rb": "def run; end\n",
    }), {
      providers: [
        createTreeSitterProvider(GO_TREE_SITTER_TABLE, { runtime: goRuntime }),
        createTreeSitterProvider(RUBY_TREE_SITTER_TABLE, { runtime: rubyRuntime }),
      ],
    });
    for (const [file, provider] of [["main.go", "go"], ["main.rb", "ruby"]] as const) {
      expect(engine.query().files(file).imports().all().limits)
        .toContainEqual(expect.objectContaining({ kind: "not-collected", provider }));
      expect(engine.query().files(file).sites({ kind: "call" }).targets({ kind: "calls" }).all().limits)
        .toContainEqual(expect.objectContaining({ kind: "not-collected", provider }));
    }
  });

  it("anchors decorated functions and classes to their collected declaration sites", () => {
    const engine = openPython({
      "main.py": [
        "def identity(value): return value", "from decorated import imported_fn, ImportedClass", "@identity",
        "def local_fn(): pass", "@identity", "class LocalClass: pass", "local_fn()", "LocalClass()",
        "imported_fn()", "ImportedClass()",
      ].join("\n"),
      "decorated.py": [
        "def identity(value): return value", "@identity", "def imported_fn(): pass", "@identity", "class ImportedClass: pass",
      ].join("\n"),
    });
    expectCallTo(engine, "main.py", "local_fn", "main.py", "local_fn");
    expectCallTo(engine, "main.py", "LocalClass", "main.py", "LocalClass");
    expectCallTo(engine, "main.py", "imported_fn", "decorated.py", "imported_fn");
    expectCallTo(engine, "main.py", "ImportedClass", "decorated.py", "ImportedClass");
  });

  it("chooses the longest dotted import binding and preserves external module paths", () => {
    const engine = openPython({
      "main.py": [
        "import pkg.a", "import pkg.b", "pkg.a.plain()", "pkg.b.bfn()", "import os", "import os.path", "os.getcwd()",
      ].join("\n"),
      "pkg/a.py": "def plain(): pass\n",
      "pkg/b.py": "def bfn(): pass\n",
    });
    expectCallTo(engine, "main.py", "pkg.a.plain", "pkg/a.py", "plain");
    expectCallTo(engine, "main.py", "pkg.b.bfn", "pkg/b.py", "bfn");
    expect(callFor(engine, "main.py", "os.getcwd")).toMatchObject({ attrs: { reason: "external" }, external: true, resolved: true });
  });

  it("resolves package symbols when dotted imports repeat the package head", () => {
    const engine = openPython({
      "direct.py": ["import pkg", "import pkg.a", "pkg.helper()"].join("\n"),
      "siblings.py": ["import pkg.a", "import pkg.b", "pkg.helper()"].join("\n"),
      "pkg/__init__.py": "def helper(): pass\n",
      "pkg/a.py": "",
      "pkg/b.py": "",
    });
    expectCallTo(engine, "direct.py", "pkg.helper", "pkg/__init__.py", "helper");
    expectCallTo(engine, "siblings.py", "pkg.helper", "pkg/__init__.py", "helper");
  });

  it("treats loop and context aliases plus global and nonlocal writes as rebindings", () => {
    const engine = openPython({
      "main.py": [
        "def h1(): pass", "def h2(): pass", "def h3(): pass", "def h4(): pass", "for h1 in []:", "    h1()",
        "def with_binding():", "    with open('x') as h2:", "        h2()", "def except_binding():", "    try:",
        "        pass", "    except Exception as h3:", "        h3()", "def global_binding():", "    global h4",
        "    h4 = 1", "    h4()", "def outer():", "    def h5(): pass", "    def inner():", "        nonlocal h5",
        "        h5 = 1", "        h5()", "    inner()",
      ].join("\n"),
    });
    for (const name of ["h1", "h2", "h3", "h4", "h5"]) {
      expect(callFor(engine, "main.py", name)).toMatchObject({ attrs: { reason: name === "h2" || name === "h3" ? "dynamic" : "reassigned" }, resolved: false });
    }
  });
});
