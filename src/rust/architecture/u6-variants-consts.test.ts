import { beforeAll, describe, expect, it } from "@jest/globals";

import { openEngine, rust } from "../../engine";
import { loadParser } from "../../engine/navigation.fixture";
import { snapshotFromFiles } from "../../snapshot";
import type { RustParser } from "../syntax";

let parser: RustParser;

beforeAll(async () => {
  parser = await loadParser();
});

const openRust = (files: Readonly<Record<string, string>>) =>
  openEngine(snapshotFromFiles(files), { cache: false, providers: [rust({ parser, parserKey: "u6-variants-consts" })] });

describe("Rust enum variants, struct fields, and const initializers", () => {
  it("extracts unit, tuple, and struct enum variants plus struct and tuple-struct fields", () => {
    const source = [
      "pub enum ItemId {",
      "  /// Unit doc",
      "  Unit = 1,",
      "  Tuple(u32, String),",
      "  Struct { pub count: u32, label: &'static str },",
      "  #[cfg(test)] TestOnly,",
      "}",
      "pub struct Config { pub max_items: usize, #[doc(hidden)] secret: u8 }",
      "pub struct Pair(pub i32, String);",
    ].join("\n");

    const engine = openRust({ "src/lib.rs": source });
    const variants = engine.query().files("src/lib.rs").declarations({ kind: "enum", name: "ItemId" })
      .members().where({ attrs: { memberKind: "variant" } }).all().items;

    expect(variants.map(({ attrs, name, subkind }) => [
      name, subkind, attrs?.variantKind, attrs?.discriminant, attrs?.hasDoc, attrs?.inCfgTest,
    ])).toEqual([
      ["Unit", "variant", "unit", "1", true, false],
      ["Tuple", "variant", "tuple", undefined, false, false],
      ["Struct", "variant", "struct", undefined, false, false],
      ["TestOnly", "variant", "unit", undefined, false, true],
    ]);

    const variantFields = engine.query().files("src/lib.rs").declarations({ kind: "enum", name: "ItemId" })
      .members({ name: "Struct" }).members().all().items;
    expect(variantFields.map(({ attrs, name, subkind }) => [
      name, subkind, attrs?.memberKind, attrs?.visibility, attrs?.typeText,
    ])).toEqual([
      ["count", "field", "field", "pub", "u32"],
      ["label", "field", "field", "private", "&'static str"],
    ]);

    const structFields = engine.query().files("src/lib.rs").declarations({ kind: "class", name: "Config" })
      .members().all().items;
    expect(structFields.map(({ attrs, name }) => [name, attrs?.memberKind, attrs?.visibility, attrs?.typeText, attrs?.docHidden]))
      .toEqual([
        ["max_items", "field", "pub", "usize", undefined],
        ["secret", "field", "private", "u8", true],
      ]);

    const tupleFields = engine.query().files("src/lib.rs").declarations({ kind: "class", name: "Pair" })
      .members().all().items;
    expect(tupleFields.map(({ attrs, name }) => [name, attrs?.visibility, attrs?.typeText])).toEqual([
      ["0", "pub", "i32"],
      ["1", "private", "String"],
    ]);
  });

  it("extracts recursive site:initializer trees, stops at call/macro/block leaves, and handles trait assoc consts", () => {
    const source = [
      "pub enum ItemId { Unit }",
      "pub enum Tag { One, Two }",
      "pub struct ItemDef {",
      "  pub id: ItemId, pub tags: &'static [Tag], pub grid: [u8; 4],",
      "  pub pair: (u8, u8), pub macro_val: usize, pub block_val: usize,",
      "}",
      "pub trait LimitSpec { const MAX_COUNT: usize; }",
      "const fn make_pair(x: u8) -> u8 { x }",
      "const fn nested_arg() -> u8 { 2 }",
      "const BASE_DEF: ItemDef = ItemDef { id: ItemId::Unit, tags: &[], grid: [0; 4], pair: (0, 0), macro_val: 0, block_val: 0 };",
      "pub const ALPHA_DEF: &ItemDef = &ItemDef {",
      "  id: ItemId::Unit,",
      "  tags: &[Tag::One, Tag::Two],",
      "  grid: [0; 4],",
      "  pair: (1, make_pair(nested_arg())),",
      "  macro_val: build_vec!(ItemId::Unit),",
      "  block_val: { let inner = 1; inner },",
      "  ..BASE_DEF",
      "};",
      "pub static BETA_DEF: ItemId = ItemId::Unit;",
    ].join("\n");

    const engine = openRust({ "src/lib.rs": source });
    const alpha = engine.query().files("src/lib.rs").declarations({ kind: "variable", name: "ALPHA_DEF" }).one();
    expect(alpha.attrs).toMatchObject({
      hasInitializer: true,
      initializerKind: "struct",
      initializerType: "ItemDef",
      itemKind: "const",
      typeText: "&ItemDef",
      visibility: "pub",
    });

    const beta = engine.query().files("src/lib.rs").declarations({ kind: "variable", name: "BETA_DEF" }).one();
    expect(beta.attrs).toMatchObject({
      hasInitializer: true,
      initializerKind: "path",
      itemKind: "static",
      typeText: "ItemId",
      valuePath: "ItemId::Unit",
    });

    const assoc = engine.query().files("src/lib.rs").declarations({ kind: "variable", name: "MAX_COUNT" }).one();
    expect(assoc.attrs).toMatchObject({
      hasInitializer: false,
      itemKind: "const",
      typeText: "usize",
    });
    expect(assoc.attrs?.initializerKind).toBeUndefined();

    const alphaSites = engine.query().files("src/lib.rs").declarations({ kind: "variable", name: "ALPHA_DEF" })
      .sites({ kind: "initializer" }).all().items;

    const paths = alphaSites.filter(({ attrs }) => attrs?.initializerKind === "path")
      .map(({ attrs }) => [attrs?.fieldName, attrs?.index, attrs?.valuePath]);
    expect(paths).toEqual([
      ["id", undefined, "ItemId::Unit"],
      [undefined, 0, "Tag::One"],
      [undefined, 1, "Tag::Two"],
      ["..", undefined, "BASE_DEF"],
    ]);

    const gridParent = alphaSites.find(({ attrs }) => attrs?.fieldName === "grid")!;
    const gridChildren = alphaSites.filter(({ id }) =>
      engine.graph.relations(["contains"]).some(({ from, to }) => from === gridParent.id && to === id));
    expect(gridChildren.map(({ attrs, text }) => [attrs?.index, attrs?.initializerKind, text]))
      .toEqual([[0, "literal", "0"]]);

    // Recursion stops at call, macro, and block leaf initializers.
    expect(alphaSites.filter(({ attrs }) => attrs?.initializerKind === "call").map(({ text }) => text))
      .toEqual(["make_pair(nested_arg())"]);
    expect(alphaSites.some(({ text }) => text === "nested_arg()")).toBe(false);
    expect(alphaSites.filter(({ attrs }) => attrs?.initializerKind === "macro").map(({ attrs }) => attrs?.fieldName))
      .toEqual(["macro_val"]);
    expect(alphaSites.filter(({ attrs }) => attrs?.initializerKind === "block").map(({ attrs }) => attrs?.fieldName))
      .toEqual(["block_val"]);
  });

  it("emits parse-error limits for malformed const declarations", () => {
    const engine = openRust({ "src/lib.rs": "pub const BROKEN: usize = ;" });
    const decls = engine.query().files("src/lib.rs").declarations({ kind: "variable" }).all();
    expect(decls.limits.some(({ kind }) => kind === "parse-error")).toBe(true);
    const inits = engine.query().files("src/lib.rs").sites({ kind: "initializer" }).expect(0);
    expect(inits.ok).toBe(false);
    expect(inits.limits.some(({ kind }) => kind === "parse-error")).toBe(true);
  });
});
