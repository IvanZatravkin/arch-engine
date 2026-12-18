import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "@jest/globals";
import { Language } from "web-tree-sitter";

import { openEngine } from "../../engine";
import { snapshotFromFiles } from "../../snapshot";
import { createTreeSitterProvider, grammarWasmPath, loadTreeSitterLanguage } from "../index";

import { RUBY_TREE_SITTER_TABLE } from "./ruby";

const rubyWasmPath = grammarWasmPath("ruby");
// Jest runs in a VM context without --experimental-vm-modules, blocking web-tree-sitter's internal dynamic import("fs/promises").
const loadFromDisk = (wasmPath: string) => Language.load(readFileSync(wasmPath));
let runtime: Awaited<ReturnType<typeof loadTreeSitterLanguage>>;

beforeAll(async () => {
  runtime = await loadTreeSitterLanguage(RUBY_TREE_SITTER_TABLE, { loadLanguage: loadFromDisk, wasmPath: rubyWasmPath });
});

const engineOf = (files: Readonly<Record<string, string>>) =>
  openEngine(snapshotFromFiles(files), {
    cache: false,
    providers: [createTreeSitterProvider(RUBY_TREE_SITTER_TABLE, { runtime })],
  });

const SYNTHETIC_RUBY_FIXTURE = [
  "require_relative \"helper\"",
  "require \"json\"",
  "",
  "CONST = 1",
  "",
  "module M",
  "  class C",
  "    def foo(x)",
  "      bar(x)",
  "      A::B.call(\"hi\")",
  "      bare_ident",
  "      CONST",
  "      x",
  "    end",
  "",
  "    def x",
  "      1",
  "    end",
  "",
  "    def self.x",
  "      2",
  "    end",
  "",
  "    class << self",
  "      def from_eigen",
  "        \"eigen\"",
  "      end",
  "    end",
  "  end",
  "end",
  "",
  "class A::B",
  "end",
  "",
  "def top_fn",
  "  \"top\"",
  "end",
].join("\n");

describe("Ruby tree-sitter table", () => {
  it("compiles cleanly against the vendored ABI 14 Ruby grammar", () => {
    expect(runtime.languageId).toBe("ruby");
    expect(RUBY_TREE_SITTER_TABLE.language.bareCallsAmbiguous).toBe(true);
    expect(RUBY_TREE_SITTER_TABLE.language.grammar?.abiVersion).toBe(14);
    expect(RUBY_TREE_SITTER_TABLE.containerSeparator).toBe("::");
    expect(RUBY_TREE_SITTER_TABLE.factsKey).toBe("ruby-symbols");
  });

  it("extracts modules, classes, scoped names, constants, top-level defs, instance/singleton methods, imports, calls, and literals", () => {
    const engine = engineOf({ "app.rb": SYNTHETIC_RUBY_FIXTURE });

    const mod = engine.query().files("app.rb").declarations({ qualifiedName: "M" }).one();
    const klass = engine.query().files("app.rb").declarations({ qualifiedName: "M::C" }).one();
    const scopedClass = engine.query().files("app.rb").declarations({ qualifiedName: "A::B" }).one();
    const constant = engine.query().files("app.rb").declarations({ qualifiedName: "CONST" }).one();
    const topFn = engine.query().files("app.rb").declarations({ qualifiedName: "top_fn" }).one();

    expect([mod.kind, mod.subkind]).toEqual(["declaration", "module"]);
    expect([klass.kind, klass.subkind]).toEqual(["declaration", "class"]);
    expect([scopedClass.kind, scopedClass.subkind]).toEqual(["declaration", "class"]);
    expect([constant.kind, constant.subkind]).toEqual(["declaration", "constant"]);
    expect([topFn.kind, topFn.subkind]).toEqual(["declaration", "function"]);

    const foo = engine.query().files("app.rb").members().where({ attrs: { qualifiedName: "M::C.foo" } }).one();
    expect([foo.kind, foo.subkind]).toEqual(["member", "method"]);

    const sameNamed = engine.query().files("app.rb").members().where({ attrs: { qualifiedName: "M::C.x" } }).all().items;
    expect(sameNamed.map(({ location, subkind }) => [subkind, location.line])).toEqual([
      ["method", 16],
      ["singleton-method", 20],
    ]);

    const eigen = engine.query().files("app.rb").members().where({ attrs: { qualifiedName: "M::C.from_eigen" } }).one();
    expect([eigen.kind, eigen.subkind]).toEqual(["member", "singleton-method"]);
    expect(engine.query().files("app.rb").declarations({ name: "from_eigen" }).expect(0).ok).toBe(true);

    const allQualifiedNames = [
      ...engine.graph.entities("declaration"),
      ...engine.graph.entities("member"),
    ].map(({ qualifiedName }) => qualifiedName);
    expect(allQualifiedNames.length).toBeGreaterThan(0);
    for (const qn of allQualifiedNames) expect(qn).not.toContain("#");

    const imports = engine.query().files("app.rb").sites({ kind: "import" }).all();
    expect(imports.limits).toEqual([]);
    expect(imports.items.map(({ name, text }) => [name, text])).toEqual([
      ["helper", "helper"],
      ["json", "json"],
    ]);

    const calls = engine.query().files("app.rb").sites({ kind: "call" }).all();
    expect(calls.limits).toEqual([]);
    expect(calls.items.map(({ attrs, name, text }) => [name, text, attrs?.receiver])).toEqual([
      ["bar", "bar", undefined],
      ["call", "A::B.call", "A::B"],
    ]);
    for (const spurious of ["require", "require_relative", "bare_ident", "CONST", "x"]) {
      expect(calls.items.some(({ name }) => name === spurious)).toBe(false);
    }

    const literals = engine.query().files("app.rb").sites({ kind: "literal" }).all();
    expect(literals.limits).toEqual([]);
    expect(literals.items.map(({ text }) => text)).toEqual([
      "\"helper\"",
      "\"json\"",
      "\"hi\"",
      "\"eigen\"",
      "\"top\"",
    ]);
  });

  it("keeps relation:calls and relation:imports as not-collected and scopes parse-error to broken files", () => {
    const engine = engineOf({
      "broken.rb": "class Broken\n  def oops(\n",
      "clean.rb": "def ok_fn\n  bar(1)\nend\n",
    });

    const importsCheck = engine.query().files("clean.rb").imports().expect(0);
    expect(importsCheck.ok).toBe(false);
    expect(importsCheck.limits.some(({ kind, detail }) => kind === "not-collected" && detail.includes("imports"))).toBe(true);

    const callsCheck = engine.query().files("clean.rb").sites({ kind: "call" }).targets({ kind: "calls" }).expect(0);
    expect(callsCheck.ok).toBe(false);
    expect(callsCheck.limits.some(({ kind, detail }) => kind === "not-collected" && detail.includes("relation:calls"))).toBe(true);

    const brokenCheck = engine.query().files("broken.rb").declarations().expect(0);
    expect(brokenCheck.ok).toBe(false);
    expect(brokenCheck.limits.filter(({ kind }) => kind === "parse-error").map(({ location }) => location?.file)).toEqual(["broken.rb"]);

    const cleanResult = engine.query().files("clean.rb").declarations({ name: "ok_fn" }).expect(1);
    expect(cleanResult.ok).toBe(true);
    expect(cleanResult.limits).toEqual([]);
  });
});
