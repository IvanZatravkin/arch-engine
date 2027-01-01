import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "@jest/globals";
import { Language } from "web-tree-sitter";

import { openEngine } from "../../engine";
import { snapshotFromFiles } from "../../snapshot";
import { createTreeSitterProvider, grammarWasmPath, loadTreeSitterLanguage } from "../index";

import { GO_TREE_SITTER_TABLE } from "./go";

const goWasmPath = grammarWasmPath("go");
// Jest runs in a VM context without --experimental-vm-modules, blocking web-tree-sitter's internal dynamic import("fs/promises").
const loadFromDisk = (wasmPath: string) => Language.load(readFileSync(wasmPath));
let runtime: Awaited<ReturnType<typeof loadTreeSitterLanguage>>;

beforeAll(async () => {
  runtime = await loadTreeSitterLanguage(GO_TREE_SITTER_TABLE, { loadLanguage: loadFromDisk, wasmPath: goWasmPath });
});

const engineOf = (files: Readonly<Record<string, string>>) =>
  openEngine(snapshotFromFiles(files), {
    cache: false,
    providers: [createTreeSitterProvider(GO_TREE_SITTER_TABLE, { runtime })],
  });

describe("Go tree-sitter table", () => {
  it("compiles cleanly against the vendored tree-sitter-go grammar", () => {
    expect(runtime.languageId).toBe("go");
  });

  it("extracts structs, multi-name and skipped embedded fields, pointer and generic receivers, interfaces, functions, consts, and vars", () => {
    const engine = engineOf({
      "client.go": [
        "package net",
        "",
        "const MaxRetries = 3",
        "var defaultPort = 8080",
        "",
        "type Embedded struct{}",
        "type Alias = string",
        "",
        "type Reader interface {",
        "\tRead(p []byte) (int, error)",
        "}",
        "",
        "type Box[T any] struct {",
        "\tvalue T",
        "}",
        "",
        "func (b *Box[T]) Get() T {",
        "\treturn b.value",
        "}",
        "",
        "func (b Box[T]) Peek() T {",
        "\treturn b.value",
        "}",
        "",
        "type socketClient struct {",
        "\tEmbedded",
        "\tconn string",
        "\tbuf []byte",
        "\ta, b int",
        "}",
        "",
        "func (s *socketClient) read() int {",
        "\treturn s.a",
        "}",
        "",
        "func (s socketClient) valMethod() int {",
        "\treturn s.b",
        "}",
        "",
        "func helper() int {",
        "\treturn 1",
        "}",
      ].join("\n"),
    });

    expect(engine.query().files("client.go").declarations({ qualifiedName: "net.MaxRetries" }).one().subkind).toBe("constant");
    expect(engine.query().files("client.go").declarations({ qualifiedName: "net.defaultPort" }).one().subkind).toBe("variable");
    expect(engine.query().files("client.go").declarations({ qualifiedName: "net.Alias" }).one().subkind).toBe("type");
    expect(engine.query().files("client.go").declarations({ qualifiedName: "net.helper" }).one().subkind).toBe("function");
    expect(engine.query().files("client.go").declarations({ exported: true }).all().items.map(({ name }) => name)).toEqual([
      "MaxRetries", "Embedded", "Alias", "Reader", "Box",
    ]);

    const reader = engine.query().files("client.go").declarations({ qualifiedName: "net.Reader" }).one();
    expect(reader.subkind).toBe("interface");
    const readerRead = engine.query().files("client.go").members().where({ attrs: { qualifiedName: "net.Reader.Read" } }).one();
    expect(readerRead.subkind).toBe("method");

    const boxGet = engine.query().files("client.go").members().where({ attrs: { qualifiedName: "net.Box.Get" } }).one();
    const boxPeek = engine.query().files("client.go").members().where({ attrs: { qualifiedName: "net.Box.Peek" } }).one();
    expect([boxGet.subkind, boxPeek.subkind]).toEqual(["method", "method"]);
    expect(engine.query().files("client.go").members().where({ attrs: { qualifiedName: "net.Box.Get" } }).container().one().qualifiedName).toBe("net.Box");

    const clientMembers = engine.query().files("client.go").declarations({ qualifiedName: "net.socketClient" }).members().all().items;
    expect(clientMembers.map(({ attrs, subkind }) => [attrs?.qualifiedName, subkind])).toEqual([
      ["net.socketClient.conn", "field"],
      ["net.socketClient.buf", "field"],
      ["net.socketClient.a", "field"],
      ["net.socketClient.b", "field"],
      ["net.socketClient.read", "method"],
      ["net.socketClient.valMethod", "method"],
    ]);
    expect(engine.query().files("client.go").members({ name: "Embedded" }).expect(0).ok).toBe(true);
  });

  it("emits all distinct site:import entities for grouped, aliased, and blank imports", () => {
    const engine = engineOf({
      "imports.go": [
        "package main",
        "",
        "import (",
        "\t\"fmt\"",
        "\talias \"os\"",
        "\t_ \"net/http\"",
        ")",
      ].join("\n"),
    });

    const imports = engine.query().files("imports.go").sites({ kind: "import" }).all();
    expect(imports.limits).toEqual([]);
    expect(new Set(imports.items.map(({ id }) => id)).size).toBe(3);
    expect(imports.items.map(({ name, text }) => [name, text])).toEqual([
      ["fmt", "fmt"],
      ["os", "os"],
      ["net/http", "net/http"],
    ]);
  });

  it("qualifies Go names with the repository directory once, using the package name at the root", () => {
    const engine = engineOf({
      "root.go": "package api\nfunc Root() {}\n",
      "bus/message.go": "package bus\ntype Client struct{}\nfunc (c Client) Serve() {}\n",
      "bus/mock/message.go": "package mock\nfunc Serve() {}\n",
    });

    expect(engine.query().files("root.go").declarations({ qualifiedName: "api.Root" }).one().name).toBe("Root");
    const method = engine.query().files("bus/message.go").members().where({ attrs: { qualifiedName: "bus.Client.Serve" } }).one();
    expect(engine.query().files("bus/message.go").members().where({ attrs: { qualifiedName: "bus.Client.Serve" } }).container().one().qualifiedName)
      .toBe("bus.Client");
    expect(method.name).toBe("Serve");
    expect(engine.query().files("bus/mock/message.go").declarations({ qualifiedName: "bus/mock.Serve" }).one().name).toBe("Serve");
  });

  it("omits function-local vars while retaining package vars and local types", () => {
    const engine = engineOf({ "locals.go": "package main\nvar packageValue int\nvar (groupedValue int)\nfunc run() { var localValue int; shortValue := 1; _ = func() { var nested int; _ = nested }; type Local struct{} }\n" });
    const declarations = engine.query().files("locals.go").declarations().all().items;
    expect(declarations.filter(({ subkind }) => subkind === "variable").map(({ name, qualifiedName, exported }) => [name, qualifiedName, exported]))
      .toEqual([["packageValue", "main.packageValue", false], ["groupedValue", "main.groupedValue", false]]);
    expect(declarations.some(({ name }) => name === "Local")).toBe(true);
  });

  it("captures selector and bare calls with optional receiver while keeping relation:calls and relation:imports not-collected", () => {
    const engine = engineOf({
      "calls.go": [
        "package main",
        "",
        "import \"fmt\"",
        "",
        "func run(s *socketClient) {",
        "\tfmt.Println()",
        "\ts.read()",
        "\thelper()",
        "\thandlers[key]()",
        "\tfunc() {}()",
        "}",
      ].join("\n"),
    });

    const calls = engine.query().files("calls.go").sites({ kind: "call" }).all();
    expect(calls.limits).toEqual([]);
    expect(calls.items.map(({ attrs, location, name, text }) => [location.line, name, text, attrs?.receiver])).toEqual([
      [6, "Println", "fmt.Println", "fmt"],
      [7, "read", "s.read", "s"],
      [8, "helper", "helper", undefined],
      [9, "", "handlers[key]()", undefined],
      [10, "", "func() {}()", undefined],
    ]);

    const importsRel = engine.query().files("calls.go").imports().expect(0);
    expect([importsRel.ok, importsRel.limits.some(({ kind }) => kind === "not-collected")]).toEqual([false, true]);
    const callsRel = engine.query().files("calls.go").sites({ kind: "call" }).targets({ kind: "calls" }).expect(0);
    expect([callsRel.ok, callsRel.limits.some(({ kind }) => kind === "not-collected")]).toEqual([false, true]);
  });

  it("captures interpreted and raw backtick string literals as site:literal", () => {
    const engine = engineOf({
      "strings.go": [
        "package main",
        "",
        "func msg() {",
        "\t_ = \"hello\"",
        "\t_ = `raw\\nbacktick`",
        "}",
      ].join("\n"),
    });

    const literals = engine.query().files("strings.go").sites({ kind: "literal" }).all();
    expect(literals.limits).toEqual([]);
    expect(literals.items.map(({ text }) => text)).toEqual(["\"hello\"", "`raw\\nbacktick`"]);
  });

  it("emits a file-scoped parse-error limit on syntax errors without tainting clean sibling files", () => {
    const engine = engineOf({
      "broken.go": "package main\nfunc broken( {\n",
      "clean.go": "package main\nfunc clean() {}\n",
    });

    const broken = engine.query().files("broken.go").declarations().expect(0);
    expect(broken.ok).toBe(false);
    expect(broken.limits).toEqual([
      expect.objectContaining({ kind: "parse-error", location: { file: "broken.go" }, provider: "go" }),
    ]);
    expect(engine.query().files("clean.go").declarations({ name: "clean" }).expect(1).ok).toBe(true);
  });

  it("associates receiver methods with top-level types when a function declares the same name", () => {
    const engine = engineOf({
      "main.go": [
        "package main",
        "type Socket struct{}",
        "func shadow() { type Socket struct{} }",
        "func (s Socket) write() {}",
      ].join("\n"),
    });

    const methodOwner = engine.query().files("main.go").members().where({ attrs: { qualifiedName: "main.Socket.write" } }).container().one();
    const localType = engine.query().files("main.go").declarations({ qualifiedName: "main.shadow.Socket" }).one();
    const localOwner = engine.query().files("main.go").declarations({ qualifiedName: "main.shadow.Socket" }).container().one();
    expect(methodOwner.location.line).toBe(2);
    expect(methodOwner.qualifiedName).toBe("main.Socket");
    expect(localType.location.line).toBe(3);
    expect(localOwner.location.line).toBe(3);
    expect(localOwner.qualifiedName).toBe("main.shadow");
  });

  it("attaches unique same-package receivers across files and scopes missing or ambiguous receiver limits", () => {
    const engine = engineOf({
      "types.go": "package p\ntype Widget struct{}\ntype Other struct{}\n",
      "methods.go": "package p\nfunc (w *Widget) Copy() {}\nfunc (g *Ghost) Orphan() {}\nfunc (c *Cross) Ambiguous() {}\nfunc (f *Foreign) WrongPackage() {}\n",
      "cross-one.go": "package p\ntype Cross struct{}\n",
      "cross-two.go": "package p\ntype Cross struct{}\n",
      "other-package.go": "package q\ntype Foreign struct{}\n",
    });
    const widget = engine.query().files("types.go").declarations({ name: "Widget" }).members().all();
    const typeFileMembers = engine.query().files("types.go").members().all();
    const other = engine.query().files("**/*.go").declarations({ name: "Other" }).members().expect(0);
    const methods = engine.query().files("methods.go").members().all();
    const ambiguous = engine.query().files("cross-one.go").declarations({ name: "Cross" }).members().expect(0);
    expect([widget.items.length, widget.items.map(({ name, location }) => [name, location.file]), widget.limits]).toEqual([1, [["Copy", "methods.go"]], []]);
    expect([typeFileMembers.items, typeFileMembers.limits]).toEqual([[], []]);
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.limits).toEqual([expect.objectContaining({
      detail: expect.stringContaining("Cross.Ambiguous"), kind: "not-collected",
      location: expect.objectContaining({ file: "methods.go" }), provider: "go",
    })]);
    expect([other.ok, other.limits]).toEqual([true, []]);
    expect(methods.items.map(({ name }) => name).sort()).toEqual(["Ambiguous", "Copy", "Orphan", "WrongPackage"]);
    const limitDetails = methods.limits.map(({ detail }) => detail);
    expect(limitDetails).toHaveLength(3);
    expect(limitDetails).toEqual(expect.arrayContaining([
      expect.stringContaining("Cross.Ambiguous"), expect.stringContaining("Foreign.WrongPackage"), expect.stringContaining("Ghost.Orphan"),
    ]));
    expect(engine.query().files("methods.go").members({ name: "Orphan" }).container().all().items.map(({ kind }) => kind))
      .toEqual(["module"]);
    expect(engine.query().files("methods.go").members({ name: "Copy" }).container().all().items.map(({ qualifiedName }) => qualifiedName))
      .toEqual(["p.Widget"]);
  });

  it("nests fields inside inline struct fields under the enclosing field rather than the outer struct", () => {
    const engine = engineOf({
      "config.go": [
        "package config",
        "type Config struct {",
        "\tTLS struct {",
        "\t\tEnabled bool",
        "\t}",
        "}\n",
      ].join("\n"),
    });

    const tls = engine.query().files("config.go").members().where({ attrs: { qualifiedName: "config.Config.TLS" } }).one();
    const enabled = engine.query().files("config.go").members().where({ attrs: { qualifiedName: "config.Config.TLS.Enabled" } }).one();
    expect([tls.subkind, enabled.subkind]).toEqual(["field", "field"]);
    expect(engine.query().files("config.go").members().where({ attrs: { qualifiedName: "config.Config.TLS" } }).container().one().qualifiedName).toBe("config.Config");
    expect(engine.query().files("config.go").members().where({ attrs: { qualifiedName: "config.Config.TLS.Enabled" } }).container().one().qualifiedName).toBe("config.Config.TLS");
    expect(engine.query().files("config.go").members().where({ attrs: { qualifiedName: "config.Config.Enabled" } }).expect(0).ok).toBe(true);
    expect(engine.query().files("config.go").declarations({ qualifiedName: "config.Config.Enabled" }).expect(0).ok).toBe(true);
  });
});
