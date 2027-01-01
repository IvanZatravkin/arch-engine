import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "@jest/globals";
import { Language } from "web-tree-sitter";

import { openEngine } from "../../engine";
import { snapshotFromFiles } from "../../snapshot";
import { createTreeSitterProvider, grammarWasmPath, loadTreeSitterLanguage } from "../index";
import { PYTHON_TREE_SITTER_TABLE, TREE_SITTER_TABLES } from "./index";

const pythonWasmPath = grammarWasmPath("python");
// Jest runs in a VM context without --experimental-vm-modules, blocking web-tree-sitter's internal dynamic import("fs/promises").
const loadFromDisk = (wasmPath: string) => Language.load(readFileSync(wasmPath));
let runtime: Awaited<ReturnType<typeof loadTreeSitterLanguage>>;

beforeAll(async () => {
  runtime = await loadTreeSitterLanguage(PYTHON_TREE_SITTER_TABLE, { loadLanguage: loadFromDisk, wasmPath: pythonWasmPath });
});

const engineOf = (files: Readonly<Record<string, string>>, options?: { globs?: readonly string[]; excludedDirectories?: readonly string[] }) =>
  openEngine(snapshotFromFiles(files), {
    cache: false,
    providers: [createTreeSitterProvider(PYTHON_TREE_SITTER_TABLE, { runtime, ...options })],
  });

describe("tree-sitter tables compilation", () => {
  it("compiles every registered table against its grammar", async () => {
    expect(Object.keys(TREE_SITTER_TABLES).sort()).toEqual(["go", "python", "ruby"]);
    for (const row of Object.values(TREE_SITTER_TABLES)) {
      const wasmPath = grammarWasmPath(row.language.id);
      const loaded = await loadTreeSitterLanguage(row, { loadLanguage: loadFromDisk, wasmPath });
      expect(loaded.languageId).toBe(row.language.id);
    }
  });
});

describe("Python table extraction", () => {
  it("marks top-level Python exports from static __all__ and falls back for dynamic or nested writes", () => {
    const engine = engineOf({
      "static.py": [
        "__all__ = [",
        "    'public', # comments do not invalidate the static list",
        "    'also_public',",
        "]",
        "def public(): pass",
        "def also_public(): pass",
        "def outside(): pass",
        "def _hidden(): pass",
        "def outer():",
        "    def nested(): pass",
      ].join("\n"),
      "tuple.py": "__all__ = ('tuple_public',)\ndef tuple_public(): pass\ndef tuple_hidden(): pass\n",
      "dynamic.py": "__all__ = make_exports()\ndef visible(): pass\ndef _hidden(): pass\n",
      "conditional.py": "if flag:\n    __all__ = ['conditional']\ndef conditional(): pass\n",
    });
    const declarations = (file: string, exported: boolean) => engine.query().files(file)
      .declarations({ exported }).all();
    const staticPublic = declarations("static.py", true);
    const staticPrivate = declarations("static.py", false);
    expect(staticPublic.items.map(({ name }) => name)).toEqual(["public", "also_public"]);
    expect(staticPrivate.items.map(({ name }) => name)).toEqual(expect.arrayContaining(["__all__", "outside", "_hidden", "outer", "nested"]));
    expect(declarations("tuple.py", true).items.map(({ name }) => name)).toEqual(["tuple_public"]);
    expect(declarations("tuple.py", false).items.map(({ name }) => name)).toEqual(expect.arrayContaining(["tuple_hidden"]));
    expect(declarations("dynamic.py", true).items.map(({ name }) => name)).toEqual(["visible"]);
    expect(declarations("dynamic.py", false).items.map(({ name }) => name)).toEqual(expect.arrayContaining(["_hidden"]));
    expect(declarations("conditional.py", true).items.map(({ name }) => name)).toEqual(["conditional"]);
    expect(declarations("conditional.py", false).items).toEqual([]);
    expect([staticPublic, staticPrivate].map(({ limits }) => limits)).toEqual([[], []]);
  });

  it("extracts decorated classes/methods, bare-annotated fields, nested functions, constants, and skips tuple unpacks", () => {
    const engine = engineOf({
      "app.py": [
        "CONST = 1",
        "a, b = 1, 2",
        "",
        "@dec1",
        "@dec2",
        "class LanePack:",
        "    mask: int",
        "    size: int = 1",
        "",
        "    @property",
        "    def v(self):",
        "        def inner():",
        "            return \"hi\"",
        "        return inner()",
        "",
        "    @v.setter",
        "    def v(self, val):",
        "        pass",
      ].join("\n"),
      "decoys.py": "# def fake(): pass\n",
    });

    const klass = engine.query().files("app.py").declarations({ qualifiedName: "LanePack" }).one();
    expect([klass.location.line, klass.location.endLine, klass.subkind]).toEqual([4, 18, "class"]);

    const mask = engine.query().files("app.py").members().where({ attrs: { qualifiedName: "LanePack.mask" } }).one();
    const size = engine.query().files("app.py").members().where({ attrs: { qualifiedName: "LanePack.size" } }).one();
    expect([mask.subkind, mask.location.line]).toEqual(["field", 7]);
    expect([size.subkind, size.location.line]).toEqual(["field", 8]);

    const accessors = engine.query().files("app.py").members().where({ attrs: { qualifiedName: "LanePack.v" } }).all().items;
    expect(accessors.map(({ location, subkind }) => [subkind, location.line, location.endLine])).toEqual([
      ["method", 10, 14],
      ["method", 16, 18],
    ]);

    const inner = engine.query().files("app.py").declarations({ qualifiedName: "LanePack.v.inner" }).one();
    expect([inner.kind, inner.subkind]).toEqual(["declaration", "function"]);
    expect(engine.query().files("app.py").members({ name: "inner" }).expect(0).ok).toBe(true);

    expect(engine.query().files("app.py").declarations({ name: "CONST" }).one().subkind).toBe("constant");
    expect(engine.query().files("app.py").declarations({ name: "a" }).expect(0).ok).toBe(true);
    expect(engine.query().files("decoys.py").declarations({ name: "fake" }).expect(0).ok).toBe(true);
  });

  it("keeps duplicate @overload, TYPE_CHECKING, and redefinitions distinct", () => {
    const engine = engineOf({
      "dups.py": [
        "if TYPE_CHECKING:",
        "    def branch(x: int) -> int: ...",
        "else:",
        "    def branch(x: str) -> str: ...",
        "",
        "@overload",
        "def ov(x: int) -> int: ...",
        "@overload",
        "def ov(x: str) -> str: ...",
      ].join("\n"),
    });
    expect(engine.query().files("dups.py").declarations({ name: "branch" }).all().items.map(({ location }) => location.line)).toEqual([2, 4]);
    expect(engine.query().files("dups.py").declarations({ name: "ov" }).all().items.map(({ location }) => location.line)).toEqual([6, 8]);
  });

  it("captures imports, calls with receiver, and string literals", () => {
    const engine = engineOf({
      "calls.py": [
        "import os",
        "import pkg.sub as ps",
        "from mod import sym",
        "from . import rel",
        "import a, b as c",
        "def run(client):",
        "    helper(\"ok\")",
        "    client.send(f\"hi {x}\")",
      ].join("\n"),
    });

    const imports = engine.query().files("calls.py").sites({ kind: "import" }).all();
    expect(imports.limits).toEqual([]);
    expect(new Set(imports.items.map(({ id }) => id)).size).toBe(6);
    expect(imports.items.map(({ name, text }) => [name, text])).toEqual([
      ["os", "os"],
      ["pkg.sub", "pkg.sub"],
      ["mod", "mod"],
      [".", "."],
      ["a", "a"],
      ["b", "b"],
    ]);

    const calls = engine.query().files("calls.py").sites({ kind: "call" }).all();
    expect(calls.limits).toEqual([]);
    expect(calls.items.map(({ attrs, name, text }) => [name, text, attrs?.receiver])).toEqual([
      ["helper", "helper", undefined],
      ["send", "client.send", "client"],
    ]);

    const literals = engine.query().files("calls.py").sites({ kind: "literal" }).all();
    expect(literals.limits).toEqual([]);
    expect(literals.items.map(({ text }) => text)).toEqual(["\"ok\"", "f\"hi {x}\""]);
    expect(engine.query().files("calls.py").sites().expect(10).ok).toBe(true);
  });

  it("is deterministic and matches split('\\n') columns on CRLF, BOM, and UTF-16 astral lines", () => {
    const bomCrlf = "\uFEFFclass Box:\r\n    emoji = \"😀é\"; label = \"😀é\"\r\n";
    const first = engineOf({ "u.py": bomCrlf });
    const second = engineOf({ "u.py": bomCrlf });
    expect(first.graph.entities("declaration")).toEqual(second.graph.entities("declaration"));
    expect(first.graph.entities("member")).toEqual(second.graph.entities("member"));

    const klass = first.query().files("u.py").declarations({ name: "Box" }).one();
    expect(klass.location.line).toBe(1);
    expect(bomCrlf.split("\n")[0]!.slice(klass.location.column - 1, klass.location.column - 1 + 5)).toBe("class");

    const label = first.query().files("u.py").members().where({ attrs: { qualifiedName: "Box.label" } }).one();
    const line2 = bomCrlf.split("\n")[1]!;
    expect(line2.slice(label.location.column - 1, label.location.endColumn! - 1)).toBe("label = \"😀é\"");
  });

  it("respects default and custom excludedDirectories and globs", () => {
    const files = {
      "dist/gen.py": "def gen(): pass\n",
      "src/app.py": "def app(): pass\n",
      "vendor/lib.py": "def lib(): pass\n",
    };
    const defaults = engineOf(files);
    expect(defaults.query().files("src/app.py").declarations({ name: "app" }).expect(1).ok).toBe(true);
    expect(defaults.query().files("dist/gen.py").declarations({ name: "gen" }).expect(0).ok).toBe(true);

    const custom = engineOf(files, { excludedDirectories: ["vendor"], globs: ["src/*.py", "vendor/*.py"] });
    expect(custom.query().files("vendor/lib.py").declarations({ name: "lib" }).expect(0).ok).toBe(true);
    expect(custom.query().files("src/app.py").declarations({ name: "app" }).expect(1).ok).toBe(true);
  });

  it("captures chained and conditional class fields while excluding method-local and conditional module assignments", () => {
    const engine = engineOf({
      "fields.py": [
        "TOP = 1",
        "if TYPE_CHECKING:",
        "    MOD_ONLY = 1",
        "",
        "class LanePack:",
        "    other = mask = 1",
        "    if True:",
        "        flag = 1",
        "    if TYPE_CHECKING:",
        "        typed_attr: int",
        "    try:",
        "        try_attr = 1",
        "    except Exception:",
        "        exc_attr = 2",
        "    def m(self):",
        "        local_var = 1",
        "        local_a = local_b = 2",
        "        return handlers[key]()",
      ].join("\n"),
    });

    expect(engine.query().files("fields.py").declarations({ name: "TOP" }).one().subkind).toBe("constant");
    expect(engine.query().files("fields.py").declarations({ name: "MOD_ONLY" }).expect(0).ok).toBe(true);
    expect(engine.query().files("fields.py").members({ name: "MOD_ONLY" }).expect(0).ok).toBe(true);

    const fields = engine.query().files("fields.py").declarations({ qualifiedName: "LanePack" }).members().all().items
      .filter(({ subkind }) => subkind === "field");
    expect(fields.map(({ location, qualifiedName }) => [qualifiedName, location.line])).toEqual([
      ["LanePack.other", 6],
      ["LanePack.mask", 6],
      ["LanePack.flag", 8],
      ["LanePack.typed_attr", 10],
      ["LanePack.try_attr", 12],
      ["LanePack.exc_attr", 14],
    ]);

    for (const local of ["local_var", "local_a", "local_b"]) {
      expect(engine.query().files("fields.py").members({ name: local }).expect(0).ok).toBe(true);
      expect(engine.query().files("fields.py").declarations({ name: local }).expect(0).ok).toBe(true);
    }

    const calls = engine.query().files("fields.py").sites({ kind: "call" }).all().items;
    expect(calls.map(({ location, name, text }) => [location.line, name, text])).toEqual([
      [18, "", "handlers[key]()"],
    ]);
  });
});
