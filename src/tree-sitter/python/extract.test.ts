import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "@jest/globals";
import { Language } from "web-tree-sitter";

import { collectTreeSitterFile } from "../collect";
import { grammarWasmPath, loadTreeSitterLanguage } from "../index";
import { PYTHON_TREE_SITTER_TABLE } from "../tables/python";
import type { TreeSitterLanguageRuntime } from "../types";
import { extractPythonImports } from "./extract-imports";
import { extractPythonScopesAndCalls } from "./extract-scopes";

let runtime: TreeSitterLanguageRuntime;

beforeAll(async () => {
  const wasmPath = grammarWasmPath("python");
  runtime = await loadTreeSitterLanguage(PYTHON_TREE_SITTER_TABLE, {
    loadLanguage: async () => Language.load(readFileSync(wasmPath)),
    wasmPath,
  });
});

const extract = (source: string) => {
  const tree = runtime.parser.parse(source);
  if (tree === null) throw new Error("Python parser returned no syntax tree");
  try {
    const scopesAndCalls = extractPythonScopesAndCalls(tree.rootNode, "fixture.py");
    return {
      ...scopesAndCalls,
      imports: extractPythonImports(tree.rootNode, "fixture.py", scopesAndCalls.scopeIdOf),
    };
  } finally {
    tree.delete();
  }
};

const span = (location: { line: number; column: number; endLine?: number; endColumn?: number }): string =>
  `${location.line}:${location.column}:${location.endLine}:${location.endColumn}`;

describe("Python CST extractors", () => {
  it("extracts import forms, aliases, relative dots, and conditional imports", () => {
    const result = extract([
      "import a",
      "import a.b",
      "import a.b as c",
      "import a, b as c",
      "from mod import x",
      "from mod import x as y",
      "from mod import (x, y as z)",
      "from . import a, b",
      "from ..pkg import (y as z, w)",
      "from x import *",
      "from . import *",
      "if TYPE_CHECKING:",
      "    import typing",
      "try:",
      "    import optional",
      "except ImportError:",
      "    from fallback import item",
    ].join("\n"));

    expect(result.imports.find(({ kind, fullModulePath }) => kind === "import" && fullModulePath === "a.b"))
      .toMatchObject({ boundName: "a", kind: "import" });
    expect(result.imports.find(({ alias }) => alias === "c"))
      .toMatchObject({ boundName: "c", fullModulePath: "a.b" });
    expect(result.imports.filter(({ kind }) => kind === "import")
      .map(({ alias, boundName, fullModulePath }) => [fullModulePath, alias, boundName])).toEqual([
      ["a", undefined, "a"], ["a.b", undefined, "a"], ["a.b", "c", "c"],
      ["a", undefined, "a"], ["b", "c", "c"], ["typing", undefined, "typing"], ["optional", undefined, "optional"],
    ]);
    expect(result.imports.filter(({ modulePath }) => modulePath === "mod")
      .map(({ alias, boundName, importedName }) => [importedName, alias, boundName])).toEqual([
      ["x", undefined, "x"], ["x", "y", "y"], ["x", undefined, "x"], ["y", "z", "z"],
    ]);

    const relative = result.imports.filter(({ dots, modulePath }) => dots > 0 && modulePath === "");
    expect(relative.map(({ boundName, dots, kind }) => [kind, boundName, dots])).toEqual([
      ["from", "a", 1], ["from", "b", 1], ["star", "*", 1],
    ]);
    expect(result.imports.filter(({ modulePath }) => modulePath === "pkg").map(({ alias, importedName }) => [importedName, alias]))
      .toEqual([["y", "z"], ["w", undefined]]);
    expect(result.imports.filter(({ kind }) => kind === "star").map(({ boundName }) => boundName)).toEqual(["*", "*"]);
    expect(result.imports.filter(({ kind }) => kind === "star").map(({ dots, modulePath }) => [dots, modulePath]))
      .toEqual([[0, "x"], [1, ""]]);
    expect(result.imports.filter(({ conditional }) => conditional).map(({ modulePath }) => modulePath))
      .toEqual(["", "", "fallback"]);
    expect(result.scopes.find(({ kind }) => kind === "module")?.lastStarImportOrder).toBeGreaterThanOrEqual(0);
    expect(result.scopes.find(({ kind }) => kind === "module")?.bindings.map(({ name }) => name)).toContain("typing");
    const fromDot = result.imports.filter(({ dots, kind, modulePath }) => dots === 1 && kind === "from" && modulePath === "");
    expect(fromDot[0]?.siteKey).toBe(fromDot[1]?.siteKey);
  });

  it("matches collected import and call locations exactly", () => {
    const source = [
      "import a.b as mod",
      "from . import item, other",
      "def run():",
      "    mod.call()",
      "    direct()",
    ].join("\n");
    const tree = runtime.parser.parse(source);
    if (tree === null) throw new Error("Python parser returned no syntax tree");
    const extracted = extractPythonScopesAndCalls(tree.rootNode, "fixture.py");
    const imports = extractPythonImports(tree.rootNode, "fixture.py", extracted.scopeIdOf);
    tree.delete();

    const collected = collectTreeSitterFile(PYTHON_TREE_SITTER_TABLE, runtime, "fixture.py", source);
    const importLocations = collected.facts.flatMap((fact) =>
      fact.kind === "site" && fact.subkind === "import" ? [span(fact.location)] : []);
    const callLocations = collected.facts.flatMap((fact) =>
      fact.kind === "site" && fact.subkind === "call" ? [span(fact.location)] : []);
    expect([...new Set(imports.map(({ siteKey }) => siteKey))].sort()).toEqual([...new Set(importLocations)].sort());
    expect(extracted.calls.map(({ siteKey }) => siteKey).sort()).toEqual(callLocations.sort());
  });

  it("records lexical bindings, conditional definitions, declarations, and CST callee kinds", () => {
    const result = extract([
      "if TYPE_CHECKING:",
      "    def cond(): pass",
      "class Box:",
      "    class_only = 1",
      "    def method(self, item: Value = default(), *args, **kwargs):",
      "        local = 1",
      "        self.field = local",
      "        values[0] = local",
      "        return self.run(), helper()",
      "def outer():",
      "    global shared",
      "    shared = 1",
      "    local = 2",
      "    def inner():",
      "        nonlocal local",
      "        return local",
      "for first, second in entries:",
      "    pass",
      "pair, other = (1, 2)",
      "items = [governs(path) for _, governs in SEMANTIC_RULES]",
      "generated = [item for item in produce()]",
      "captured = (value := make())",
      "with manager() as resource:",
      "    pass",
      "try:",
      "    pass",
      "except Exception as err:",
      "    pass",
      "del gone",
      "fn()",
      "a.b.fn()",
      "obj . meth ()",
      "foo().bar()",
      "handlers[key]()",
      "a[0].m()",
      "(lambda: 1)()",
    ].join("\n"));
    const module = result.scopes.find(({ kind }) => kind === "module")!;
    const classScope = result.scopes.find(({ kind }) => kind === "class")!;
    const methodScope = result.scopes.find(({ parentId }) => parentId === classScope.id && parentId !== null)!;
    const outer = result.scopes.find(({ kind, bindings }) => kind === "function" && bindings.some(({ name }) => name === "inner"))!;
    const inner = result.scopes.find(({ parentId }) => parentId === outer.id)!;
    const comprehension = result.scopes.find(({ kind }) => kind === "comprehension")!;

    expect(module.bindings.find(({ name }) => name === "cond")).toMatchObject({ conditional: true, kind: "def" });
    expect(classScope.bindings.find(({ name }) => name === "class_only")).toMatchObject({ kind: "assign" });
    expect(methodScope.bindings.map(({ name }) => name)).toEqual(expect.arrayContaining(["self", "item", "args", "kwargs"]));
    expect(methodScope.bindings.map(({ name }) => name)).not.toContain("class_only");
    expect(outer.globals).toEqual(["shared"]);
    expect(inner.nonlocals).toEqual(["local"]);
    expect(module.bindings.map(({ name }) => name)).toEqual(expect.arrayContaining(["first", "second", "pair", "other"]));
    expect(comprehension.bindings.find(({ name }) => name === "governs")).toMatchObject({ kind: "loop" });
    expect(result.calls.find(({ text }) => text === "governs(path)")?.scopeId).toBe(comprehension.id);
    expect(result.calls.find(({ text }) => text === "produce()")?.scopeId).toBe(module.id);
    expect(module.bindings.find(({ name }) => name === "value")).toMatchObject({ kind: "assign" });
    expect(module.bindings.find(({ name }) => name === "resource")).toMatchObject({ kind: "assign", conditional: true });
    expect(module.bindings.find(({ name }) => name === "err")).toMatchObject({ kind: "assign", conditional: true });
    expect(module.bindings.find(({ name }) => name === "gone")).toMatchObject({ kind: "del" });

    const callees = new Map(result.calls.map(({ text, calleeKind, chain }) => [text, { calleeKind, chain }]));
    expect(callees.get("fn()")).toEqual({ calleeKind: "bare", chain: ["fn"] });
    expect(callees.get("a.b.fn()")).toEqual({ calleeKind: "attribute", chain: ["a", "b", "fn"] });
    expect(callees.get("obj . meth ()")).toEqual({ calleeKind: "attribute", chain: ["obj", "meth"] });
    for (const text of ["foo().bar()", "handlers[key]()", "a[0].m()", "(lambda: 1)()"]) {
      expect(callees.get(text)?.calleeKind).toBe("dynamic");
      expect(callees.get(text)?.chain).toEqual([]);
    }
  });
});
