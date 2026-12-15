import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { beforeAll, describe, expect, it } from "@jest/globals";
import { Language, Parser } from "web-tree-sitter";

import { openEngine, rust } from "../../engine";
import { SnapshotFileSystem, captureDirectory } from "../../snapshot";
import { rustParserWasmPath } from "../wasm";

let parser: Parser;

beforeAll(async () => {
  await Parser.init();
  parser = new Parser();
  parser.setLanguage(await Language.load(fs.readFileSync(rustParserWasmPath())));
});

const withRustFiles = (files: Readonly<Record<string, string>>, inspect: (snapshot: SnapshotFileSystem) => void): void => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "signatures-rust-u3b-"));
  try {
    for (const [filePath, source] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, filePath)), { recursive: true });
      fs.writeFileSync(path.join(root, filePath), source);
    }
    inspect(new SnapshotFileSystem(captureDirectory(root, "u3b-sig-synthetic", { capture: () => true })));
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
};

describe("Rust syntactic function signatures", () => {
  it("extracts normalized single-line signatures across Rust function declarations", () => {
    const source = [
      "pub fn add(a: i32, b: i32) -> i32 { a + b }",
      "fn notify(msg: &str) {}",
      "pub fn spaced( a : i32 , b : &'static str ) -> &'static str { b }",
      "pub fn multiline(",
      "  // first argument",
      "  first: Vec<",
      "    String,",
      "  >,",
      "  second: Option<i32>, /* inline */",
      ") -> Result<",
      "  usize,",
      "  String,",
      "> { Ok(first.len()) }",
      "pub fn generic_pair<T: Clone, U>(left: &T, right: U) -> (T, U) { (left.clone(), right) }",
      "pub trait Service {",
      "  fn poll(&mut self, token: u64) -> bool;",
      "  fn ping(&self);",
      "}",
      "pub struct Worker;",
      "impl Worker {",
      "  pub fn read(&self) -> usize { 0 }",
      "  pub fn write(&mut self, value: usize) {}",
      "}",
    ].join("\n");

    withRustFiles({ "src/lib.rs": source }, (snapshot) => {
      const provider = rust({ parser, parserKey: "sig-test" });
      expect(provider.configKey).toContain("rust-architecture-u6-v2");

      const engine = openEngine(snapshot, { cache: false, providers: [provider] });
      const byName = new Map(
        engine.query().files("src/lib.rs").declarations().all().items
          .filter(({ subkind }) => subkind === "function")
          .map((entity) => [entity.name!, entity]),
      );

      const expected: ReadonlyArray<readonly [string, string]> = [
        ["add", "(a: i32, b: i32) -> i32"],
        ["notify", "(msg: &str)"],
        ["spaced", "(a: i32, b: &'static str) -> &'static str"],
        ["multiline", "(first: Vec<String>, second: Option<i32>) -> Result<usize, String>"],
        ["generic_pair", "(left: &T, right: U) -> (T, U)"],
        ["poll", "(&mut self, token: u64) -> bool"],
        ["ping", "(&self)"],
        ["read", "(&self) -> usize"],
        ["write", "(&mut self, value: usize)"],
      ];

      for (const [name, signature] of expected) {
        const entity = byName.get(name);
        expect(entity?.certainty).toBe("syntax");
        expect(entity?.attrs?.signature).toBe(signature);
      }
    });
  });

  it("preserves cfg(test) attribution and syntax recovery limits alongside signatures", () => {
    const testSource = [
      "pub mod broken;",
      "#[cfg(test)] mod tests {",
      "  fn helper() { test_call(); }",
      "}",
    ].join("\n");
    const brokenSource = [
      "pub fn valid(x: i32) -> i32 { x }",
      "pub fn broken(a: i32 {",
    ].join("\n");

    withRustFiles({ "src/lib.rs": testSource, "src/broken.rs": brokenSource }, (snapshot) => {
      const provider = rust({ parser, parserKey: "sig-test" });
      const engine = openEngine(snapshot, { cache: false, providers: [provider] });

      const helper = engine.query().files("src/lib.rs").declarations({ name: "helper" }).one();
      expect(helper.certainty).toBe("syntax");
      expect(helper.attrs?.signature).toBe("()");

      const testCall = engine.query().files("src/lib.rs").sites({ kind: "call", text: "test_call" }).one();
      expect(testCall.attrs?.inCfgTest).toBe(true);

      const broken = engine.query().files("src/broken.rs").declarations().all();
      const valid = broken.items.find(({ name }) => name === "valid");
      expect(valid?.certainty).toBe("syntax");
      expect(valid?.attrs?.signature).toBe("(x: i32) -> i32");
      expect(broken.limits.some(({ detail, kind }) => kind === "parse-error" && detail.includes("parse errors"))).toBe(true);
      const brokenSites = engine.query().files("src/broken.rs").sites({ kind: "call" }).all();
      expect(brokenSites.limits.some(({ detail, kind }) => kind === "not-collected" && detail.includes("Rust syntax recovery"))).toBe(true);
    });
  });
});
