import fs from "node:fs";

import { beforeAll, describe, expect, it } from "@jest/globals";
import { Language, Parser } from "web-tree-sitter";

import { openEngine, rust } from "../engine";
import { snapshotFromFiles } from "../snapshot";
import { rustParserWasmPath } from "./wasm";

let parser: Parser;

beforeAll(async () => {
  await Parser.init();
  parser = new Parser();
  parser.setLanguage(await Language.load(fs.readFileSync(rustParserWasmPath())));
});

describe("Rust grammar recovery", () => {
  it("keeps malformed Rust fail-closed", () => {
    const engine = openEngine(snapshotFromFiles({ "src/lib.rs": "pub fn broken(value: i32 {" }), {
      cache: false,
      providers: [rust({ parser, parserKey: "raw-reference" })],
    });
    const declarations = engine.query().files("src/lib.rs").declarations().all();
    const calls = engine.query().files("src/lib.rs").sites({ kind: "call" }).all();
    expect(declarations.limits.some(({ kind }) => kind === "parse-error")).toBe(true);
    expect(calls.limits.some(({ kind }) => kind === "not-collected")).toBe(true);
  });
});
