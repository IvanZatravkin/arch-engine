import fs from "node:fs";

import { beforeAll, describe, expect, it } from "@jest/globals";
import { Language, Parser } from "web-tree-sitter";

import { openEngine } from "../engine";
import { createSnapshot } from "../snapshot";

import { go } from "./index";
import { createGoParser } from "./syntax";

let provider: ReturnType<typeof go>;
let goParser: ReturnType<typeof createGoParser>;

beforeAll(async () => {
  await Parser.init();
  const parser = new Parser();
  const grammar = fs.readFileSync(require.resolve("tree-sitter-go/tree-sitter-go.wasm"));
  parser.setLanguage(await Language.load(grammar));
  const tags = fs.readFileSync(require.resolve("tree-sitter-go/queries/tags.scm"), "utf8");
  goParser = createGoParser(parser, tags);
  provider = go({ parser: goParser, parserKey: "tree-sitter-go-0.25.0+tags-v1" });
});

const fixture = (files: Readonly<Record<string, string>>) => openEngine(createSnapshot({ files, label: "go-fixture", source: "memory" }), { providers: [provider], cache: false });

describe("captured Go declarations", () => {
  it("queries types, every named field and pointer generic receiver methods", () => {
    const engine = fixture({
      "main.go": [
        "package main",
        "",
        "type socketClient[T any] struct {",
        "\tconn int",
        "\tbuf, scratch int",
        "}",
        "",
        "func (c *socketClient[T]) write() int {",
        "\ttype Local struct { z int }",
        "\t/* 😀 */ return 1 }",
      ].join("\n"),
    });
    const type = engine.query().files("main.go").declarations({ qualifiedName: "socketClient" }).one();
    const fields = engine.query().files("main.go").members().where({ attrs: { qualifiedName: "socketClient.buf" } }).all().items;
    const scratch = engine.query().files("main.go").members().where({ attrs: { qualifiedName: "socketClient.scratch" } }).one();
    const method = engine.query().files("main.go").members().where({ attrs: { qualifiedName: "socketClient.write" } }).one();
    expect([type.location.line, type.location.endLine]).toEqual([3, 6]);
    expect(fields.map(({ name, location }) => [name, location.line, location.endLine])).toEqual([["buf", 5, 5]]);
    expect(scratch.location.line).toBe(5);
    expect([method.location.line, method.location.endLine, method.subkind]).toEqual([8, 10, "method"]);
    expect(method.location.endColumn).toBe("\t/* 😀 */ return 1 }".length + 1);
    const localOwner = engine.query().files("main.go").declarations({ qualifiedName: "socketClient.write.Local" }).container().one();
    const methodOwner = engine.query().files("main.go").members().where({ attrs: { qualifiedName: "socketClient.write" } }).container().one();
    expect(localOwner.qualifiedName).toBe("socketClient.write");
    expect(methodOwner.qualifiedName).toBe("socketClient");
  });

  it("ignores reference and var or const tag captures as declarations", () => {
    const engine = fixture({ "main.go": "package main\n\nvar value = 1\nconst limit = 2\nfunc run() { println(value) }\n" });
    expect(engine.query().files("main.go").declarations({ name: "value" }).expect(0).ok).toBe(true);
    expect(engine.query().files("main.go").declarations({ name: "limit" }).expect(0).ok).toBe(true);
    expect(engine.query().files("main.go").declarations({ name: "run" }).one().name).toBe("run");
  });

  it("associates receiver methods with top-level types when a function declares the same name", () => {
    const engine = fixture({ "main.go": [
      "package main",
      "type Socket struct{}",
      "func shadow() { type Socket struct{} }",
      "func (s Socket) write() {}",
    ].join("\n") });
    const methodOwner = engine.query().files("main.go").members().where({ attrs: { qualifiedName: "Socket.write" } }).container().one();
    const localOwner = engine.query().files("main.go").declarations({ qualifiedName: "shadow.Socket" }).container().one();
    expect(methodOwner.location.line).toBe(2);
    expect(localOwner.location.line).toBe(3);
  });

  it("collects only files in the effective universe for an explicit dist glob", () => {
    const distProvider = go({
      excludedDirectories: ["dist", "target"], globs: ["dist/**/*.go", "**/*.go"],
      parser: goParser, parserKey: "tree-sitter-go-0.25.0+tags-v1",
    });
    expect([distProvider.sourceGlobs, distProvider.excludedDirectories]).toEqual([
      ["dist/**/*.go", "**/*.go"], ["dist", "target"],
    ]);
    const engine = openEngine(createSnapshot({ files: {
      "dist/generated.go": "package main\ntype Generated struct{}\n",
      "main.go": "package main\ntype Visible struct{}\n",
    }, label: "go-glob-fixture", source: "memory" }), { providers: [distProvider], cache: false });
    expect(engine.query().declarations({ name: "Generated" }).expect(0).ok).toBe(true);
    expect(engine.query().declarations({ name: "Visible" }).one().name).toBe("Visible");
  });
});
