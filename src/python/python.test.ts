import fs from "node:fs";

import { beforeAll, describe, expect, it } from "@jest/globals";
import { Language, Parser } from "web-tree-sitter";

import { createMemoryStoreCache, openEngine } from "../engine";
import { createSnapshot } from "../snapshot";

import { python } from "./index";
import { createPythonParser } from "./syntax";

let provider: ReturnType<typeof python>;
let pythonParser: ReturnType<typeof createPythonParser>;

beforeAll(async () => {
  await Parser.init();
  const parser = new Parser();
  const grammar = fs.readFileSync(require.resolve("tree-sitter-python/tree-sitter-python.wasm"));
  parser.setLanguage(await Language.load(grammar));
  const tags = fs.readFileSync(require.resolve("tree-sitter-python/queries/tags.scm"), "utf8");
  pythonParser = createPythonParser(parser, tags);
  provider = python({ parser: pythonParser, parserKey: "tree-sitter-python-0.25.0+tags-v1" });
});

const fixture = (files: Readonly<Record<string, string>>) => openEngine(createSnapshot({ files, label: "python-fixture", source: "memory" }), { providers: [provider], cache: false });

describe("captured Python declarations", () => {
  it("queries qualified classes, members and functions with source spans", () => {
    const engine = fixture({
      "app.py": [
        "class LanePack:",
        "    size: int = 1",
        "    mask: int = 0",
        "",
        "    def pack(self):",
        "        return 1",
        "",
        "    def unpack(self):",
        "        return 2",
        "",
        "    @property",
        "    def v(self):",
        "        return 1",
        "",
        "    @v.setter",
        "    def v(self, value):",
        "        pass",
        "",
        "",
        "def run():",
        "    return 1",
      ].join("\n"),
      "decoys.py": "# def fake(): pass\ntext = 'def pretend(): pass'\n",
    });
    const klass = engine.query().files("app.py").declarations({ qualifiedName: "LanePack" }).one();
    const mask = engine.query().files("app.py").members().where({ attrs: { qualifiedName: "LanePack.mask" } }).one();
    const unpack = engine.query().files("app.py").members().where({ attrs: { qualifiedName: "LanePack.unpack" } }).one();
    const values = engine.query().files("app.py").members().where({ attrs: { qualifiedName: "LanePack.v" } }).all().items;
    const run = engine.query().files("app.py").declarations({ qualifiedName: "run" }).one();
    expect([klass.location.line, klass.location.endLine]).toEqual([1, 17]);
    expect([mask.location.line, mask.location.endLine, mask.subkind]).toEqual([3, 3, "field"]);
    expect([unpack.location.line, unpack.location.endLine, unpack.subkind]).toEqual([8, 9, "method"]);
    expect(values.map(({ location }) => [location.line, location.endLine])).toEqual([[12, 13], [16, 17]]);
    expect([run.location.line, run.location.endLine]).toEqual([20, 21]);
    expect(engine.query().files("decoys.py").declarations({ name: "fake" }).expect(0).ok).toBe(true);
  });

  it("keeps duplicate methods at distinct definition locations", () => {
    const engine = fixture({ "app.py": "class Box:\n    @property\n    def value(self): return 1\n    @value.setter\n    def value(self, item): pass\n" });
    const values = engine.query().files("app.py").members().where({ attrs: { qualifiedName: "Box.value" } }).all().items;
    expect(values.map(({ location }) => [location.line, location.endLine])).toEqual([[3, 3], [5, 5]]);
  });

  it("uses tree-sitter UTF-16 columns after astral and BMP characters", () => {
    const source = "class Box:\n    emoji = \"😀é\"; label = \"😀é\"\n";
    const engine = fixture({ "unicode.py": source });
    const label = engine.query().files("unicode.py").members().where({ attrs: { qualifiedName: "Box.label" } }).one();
    const line = source.split("\n")[1]!;

    expect([label.location.column, label.location.endColumn]).toEqual([20, 33]);
    expect(line.slice(label.location.column - 1, label.location.endColumn! - 1)).toBe("label = \"😀é\"");
  });

  it("keeps parsed modules in the provider universe", () => {
    const snapshot = createSnapshot({
      files: {
        "dist/generated.py": "def generated(): return 1\n",
        "vendor/shim.py": "def shim(): return 1\n",
        "src/clean.py": "def clean(): return 1\n",
      },
      label: "python-glob-fixture", source: "memory",
    });
    const query = (options: Omit<Parameters<typeof python>[0], "parser">) =>
      openEngine(snapshot, { providers: [python({ ...options, parser: pythonParser })], cache: false }).query();

    const defaults = query({});
    expect(defaults.files("src/clean.py").declarations({ name: "clean" }).expect(1).ok).toBe(true);
    expect(defaults.files("dist/generated.py").declarations({ name: "generated" }).expect(0).ok).toBe(true);

    const vendorOptions = { globs: ["vendor/*.py", "src/*.py"], excludedDirectories: ["vendor"] };
    const vendorProvider = python({ ...vendorOptions, parser: pythonParser });
    expect([vendorProvider.sourceGlobs, vendorProvider.excludedDirectories]).toEqual([
      ["vendor/*.py", "src/*.py"], ["vendor"],
    ]);
    const vendorExcluded = query(vendorOptions);
    expect(vendorExcluded.files("src/clean.py").declarations({ name: "clean" }).expect(1).ok).toBe(true);
    expect(vendorExcluded.files("vendor/shim.py").declarations({ name: "shim" }).expect(0).ok).toBe(true);

    const vendorIncluded = query({ globs: ["vendor/*.py", "src/*.py"], excludedDirectories: [] });
    expect(vendorIncluded.files("vendor/shim.py").declarations({ name: "shim" }).expect(1).ok).toBe(true);
    expect(vendorIncluded.files("src/clean.py").declarations({ name: "clean" }).expect(1).ok).toBe(true);
  });

  it("retains recovered declarations and marks their file incomplete", () => {
    const engine = fixture({ "broken.py": "def observed():\n    return 1\n\nclass Broken(:\n" });
    const result = engine.query().files("broken.py").declarations({ qualifiedName: "observed" }).all();
    expect(result.items).toHaveLength(1);
    expect(result.limits).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "parse-error", provider: "python", location: { file: "broken.py" } })]));
  });

  it("reuses equal parser identities and bypasses a cache entry when the identity changes", () => {
    let parses = 0;
    const counted = {
      definitions: pythonParser.definitions,
      parse(source: string) {
        parses += 1;
        return pythonParser.parse(source);
      },
    };
    const snapshot = createSnapshot({ files: { "app.py": "def run(): return 1\n" }, label: "cache-fixture", source: "memory" });
    const cache = createMemoryStoreCache();
    const firstProvider = python({ parser: counted, parserKey: "same-parser-and-tags" });
    const cold = openEngine(snapshot, { providers: [firstProvider], cache }).query().files("app.py").declarations().all();
    const warm = openEngine(snapshot, { providers: [firstProvider], cache }).query().files("app.py").declarations().all();
    expect(warm).toEqual(cold);
    expect(parses).toBe(1);
    openEngine(snapshot, { providers: [python({ parser: counted, parserKey: "different-parser-and-tags" })], cache });
    expect(parses).toBe(2);
  });
});
