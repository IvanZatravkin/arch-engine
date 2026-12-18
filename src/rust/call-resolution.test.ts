import { beforeAll, describe, expect, it } from "@jest/globals";

import { openEngine, readLimits, rust } from "../engine";
import { loadParser } from "../engine/navigation.fixture";
import type { Relation } from "../engine/schema";
import { snapshotFromFiles } from "../snapshot";

let parser: Awaited<ReturnType<typeof loadParser>>;

beforeAll(async () => { parser = await loadParser(); });

const openRust = (files: Readonly<Record<string, string>>) => openEngine(snapshotFromFiles(files), {
  cache: false,
  providers: [rust({ parser, parserKey: "rust-call-resolution" })],
});

const relationFor = (engine: ReturnType<typeof openRust>, text: string): Relation => {
  const site = engine.graph.entities("site").find(({ provider, subkind, text: siteText }) =>
    provider === "rust" && subkind === "call" && siteText === text);
  return engine.graph.relations(["calls"]).find(({ from }) => from === site?.id)!;
};

const workspace = () => openRust({
  "Cargo.toml": "[workspace]\nmembers = [\"crate_a\", \"crate_b\"]\n",
  "crate_a/Cargo.toml": "[package]\nname = \"crate-a\"\nversion = \"0.1.0\"\n[dependencies]\ncrate-b = { path = \"../crate_b\" }\n",
  "crate_a/src/lib.rs": [
    "mod audio; mod helper; mod target; mod table; mod first; mod second;",
    "use crate::audio::encode;",
    "use crate::audio::encode as alias;",
    "use crate::audio::*;",
    "use crate::target::target_fn;",
    "use crate::table::lookup_cue;",
    "pub use crate::audio::reexported as root_reexport;",
    "use crate::first::*; use crate::second::*;",
    "macro_rules! local_macro { () => {} }",
    "pub struct Type;",
    "fn run() {",
    "  encode(); alias(); globbed(); target_fn(); lookup_cue(); helper::ping();",
    "  crate_b::bar::baz(); crate::audio::generic::<u8>(); root_reexport(); local_macro!();",
    "  { use crate::audio::scoped as block_alias; block_alias(); }",
    "  (|| {})(); let value = 1; value.to_string(); duplicate();",
    "  std::mem::drop(()); ::std::mem::drop(()); crate::audio::external_alias(); Type::make(); missing();",
    "  Wrapper::<u8>::encode(); <Wrapper<u8> as Tr>::encode();",
    "}",
  ].join("\n"),
  "crate_a/src/audio.rs": "pub use std::thread::yield_now as external_alias; pub fn encode() {} pub fn generic<T>() {} pub fn globbed() {} pub fn reexported() {} pub fn scoped() {}",
  "crate_a/src/helper.rs": "pub fn ping() {}",
  "crate_a/src/target.rs": "pub fn target_fn() {}",
  "crate_a/src/table.rs": "pub fn lookup_cue() {}",
  "crate_a/src/first.rs": "pub fn duplicate() {}",
  "crate_a/src/second.rs": "pub fn duplicate() {}",
  "crate_b/Cargo.toml": "[package]\nname = \"crate-b\"\nversion = \"0.1.0\"\n",
  "crate_b/src/lib.rs": "pub mod bar;",
  "crate_b/src/bar.rs": "pub fn baz() {}",
});

describe("Rust call resolution", () => {
  it("joins local, aliased, glob, re-exported, macro, scoped, and Cargo dependency calls to their defining files", () => {
    const engine = workspace();
    const internal = [
      ["encode", "crate_a/src/audio.rs", "encode"],
      ["alias", "crate_a/src/audio.rs", "encode"],
      ["globbed", "crate_a/src/audio.rs", "globbed"],
      ["target_fn", "crate_a/src/target.rs", "target_fn"],
      ["lookup_cue", "crate_a/src/table.rs", "lookup_cue"],
      ["helper::ping", "crate_a/src/helper.rs", "ping"],
      ["crate_b::bar::baz", "crate_b/src/bar.rs", "baz"],
      ["crate::audio::generic", "crate_a/src/audio.rs", "generic"],
      ["root_reexport", "crate_a/src/audio.rs", "reexported"],
      ["local_macro!", "crate_a/src/lib.rs", "local_macro"],
      ["block_alias", "crate_a/src/audio.rs", "scoped"],
    ];
    for (const [text, targetFile, targetName] of internal) {
      expect(relationFor(engine, text)).toMatchObject({
        attrs: { targetFile, targetName }, certainty: "syntax", kind: "calls", provider: "rust", resolved: true,
        to: expect.any(String),
      });
    }
    expect(engine.query().files("crate_a/src/lib.rs").sites({ kind: "call" }).targets({ kind: "calls" }).all()
      .limits.filter(({ kind }) => kind === "not-collected")).toEqual([]);
    expect(readLimits(engine, "rust")).toEqual([]);
  });

  it("reports dispatch, glob ambiguity, external paths, associated functions, and unresolved names without limits", () => {
    const engine = workspace();
    expect(relationFor(engine, "<expr>")).toMatchObject({ attrs: { reason: "dispatch" }, resolved: false });
    expect(relationFor(engine, "value.to_string")).toMatchObject({ attrs: { reason: "dispatch" }, resolved: false });
    expect(relationFor(engine, "duplicate")).toMatchObject({ attrs: { candidateCount: 2, reason: "ambiguous" }, resolved: false });
    expect(relationFor(engine, "std::mem::drop")).toMatchObject({ attrs: { reason: "external" }, external: true, resolved: true });
    expect(relationFor(engine, "::std::mem::drop")).toMatchObject({ attrs: { reason: "external" }, external: true, resolved: true });
    expect(relationFor(engine, "crate::audio::external_alias")).toMatchObject({ attrs: { reason: "external" }, external: true, resolved: true });
    expect(relationFor(engine, "Type::make")).toMatchObject({ attrs: { detail: "associated function not resolved", reason: "unresolved" }, resolved: false });
    expect(relationFor(engine, "Wrapper::encode")).toMatchObject({ resolved: false, toText: "Wrapper::encode" });
    expect(relationFor(engine, "Tr::encode")).toMatchObject({ resolved: false, toText: "Tr::encode" });
    expect(relationFor(engine, "missing")).toMatchObject({ attrs: { reason: "unresolved" }, resolved: false });
    expect(readLimits(engine, "rust")).toEqual([]);
  });

  it("resolves child-module calls in a snapshot without Cargo metadata", () => {
    const engine = openRust({
      "src/lib.rs": "mod helper; fn run() { helper::ping(); }",
      "src/helper.rs": "pub fn ping() {}",
    });
    expect(relationFor(engine, "helper::ping")).toMatchObject({
      attrs: { targetFile: "src/helper.rs", targetName: "ping" }, resolved: true,
    });
  });
});
