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
  openEngine(snapshotFromFiles(files), { cache: false, providers: [rust({ parser, parserKey: "u6-type-paths" })] });

describe("Rust type-reference sites", () => {
  it("collects written type paths across AST contexts and excludes primitives, lifetimes, and macro tokens", () => {
    const source = [
      "pub mod sim_a { pub struct State; }",
      "pub struct Outer<T>(T);",
      "pub struct Inner<T>(T);",
      "pub struct Leaf;",
      "pub struct Item { pub label: u8 }",
      "pub trait Marker {}",
      "pub trait Handler<T: Clone>: Marker where T: Send {",
      "  type Output: Sync;",
      "  fn handle(&self, input: &T) -> Self::Output;",
      "}",
      "pub struct Boxed<T> { pub state: std::sync::Arc<crate::sim_a::State>, pub nested: Outer<Inner<Leaf>>, pub val: T }",
      "pub enum Event { Named { target: Item }, Tuple(Leaf, u8) }",
      "pub type Buf<'a, T> = &'a [T; length_macro!()];",
      "impl<T: Clone> Handler<T> for Boxed<T> {",
      "  type Output = Item;",
      "  fn handle(&self, _input: &T) -> Self::Output {",
      "    let _unit: () = ();",
      "    let _cast = 1usize as usize;",
      "    let _v = Vec::<crate::sim_a::State>::new();",
      "    let _c = |x: Item| -> Item { x };",
      "    let _e = Event::Named { target: Item { label: 0 } };",
      "    if let Event::Named { target } = _e { let _ = target; }",
      "    if let Event::Tuple(leaf, _) = Event::Tuple(Leaf, 1) { let _ = leaf; }",
      "    fake_macro!(MacroFakeType);",
      "    foo::<T>()",
      "  }",
      "}",
      "fn diverge() -> ! { loop {} }",
    ].join("\n");

    const engine = openRust({ "src/lib.rs": source });
    const result = engine.query().files("src/lib.rs").sites({ kind: "type-reference" }).all();
    const refs = result.items;
    const texts = refs.map(({ text }) => text);

    expect(result.limits).toEqual([]);
    expect(texts).toEqual(expect.arrayContaining([
      "Clone", "Send", "Sync", "T", "Self::Output", "std::sync::Arc", "crate::sim_a::State",
      "Outer", "Inner", "Leaf", "Item", "Marker", "Handler", "Boxed", "Vec", "Event::Named", "Event::Tuple",
    ]));
    expect(texts).not.toContain("u8");
    expect(texts).not.toContain("usize");
    expect(texts).not.toContain("()");
    expect(texts).not.toContain("!");
    expect(texts).not.toContain("'a");
    expect(texts).not.toContain("MacroFakeType");

    const arcRef = refs.find(({ text }) => text === "std::sync::Arc");
    expect(arcRef?.attrs).toMatchObject({
      isTypeParameter: false,
      resolved: false,
      typeContext: "field",
      writtenType: "std::sync::Arc<crate::sim_a::State>",
    });

    const vecRef = refs.find(({ text }) => text === "Vec");
    expect(vecRef?.attrs).toMatchObject({
      enclosingFunction: "handle",
      isTypeParameter: false,
      resolved: false,
      typeContext: "turbofish",
      writtenType: "Vec::<crate::sim_a::State>",
    });

    const turboParam = refs.find(({ attrs, text }) => text === "T" && attrs?.typeContext === "turbofish");
    expect(turboParam?.attrs).toMatchObject({ enclosingFunction: "handle", isTypeParameter: true });

    const structExprRef = refs.find(({ attrs, text }) => text === "Item" && attrs?.typeContext === "struct-expr");
    expect(structExprRef?.attrs?.enclosingFunction).toBe("handle");
    expect(refs.filter(({ attrs }) => attrs?.typeContext === "pattern").map(({ text }) => text))
      .toEqual(["Event::Named", "Event::Tuple"]);
    expect(refs.some(({ attrs, text }) => text === "Handler" && attrs?.typeContext === "impl")).toBe(true);
    expect(refs.some(({ attrs, text }) => text === "T" && attrs?.typeContext === "alias")).toBe(true);
    expect(refs.some(({ attrs, text }) => text === "Send" && attrs?.typeContext === "bound")).toBe(true);
    expect(refs.some(({ attrs, text }) => text === "Marker" && attrs?.typeContext === "trait")).toBe(true);

    const macroCalls = engine.query().files("src/lib.rs").sites({ kind: "call", text: "length_macro!" }).expect(1);
    expect(macroCalls.ok).toBe(true);
  });

  it("distinguishes Self, scoped generic parameters, cfg(test), and plain #[test]", () => {
    const source = [
      "pub struct State;",
      "pub struct Holder<T>(T);",
      "impl<T> Holder<T> {",
      "  pub fn clone_self(&self, other: Self, item: T) -> State {",
      "    fn nested_concrete(s: T) -> State { let _ = s; State }",
      "    let _ = (other, item, nested_concrete);",
      "    State",
      "  }",
      "}",
      "#[cfg(test)] mod tests {",
      "  use super::State;",
      "  fn helper(s: State) -> State { s }",
      "}",
      "#[cfg(all(test, feature = \"extra\"))] fn cfg_all_fn(s: State) -> State { s }",
      "#[test] fn plain_test_fn() { let _: State = State; }",
    ].join("\n");

    const engine = openRust({ "src/lib.rs": source });
    const refs = engine.query().files("src/lib.rs").sites({ kind: "type-reference" }).all().items;

    const selfRef = refs.find(({ text }) => text === "Self");
    expect(selfRef?.attrs).toMatchObject({ inCfgTest: false, isTypeParameter: false });

    const paramT = refs.find(({ attrs, text }) => text === "T" && attrs?.enclosingFunction === "clone_self");
    expect(paramT?.attrs?.isTypeParameter).toBe(true);

    // Nested functions introduce their own generic scope and do not inherit outer T.
    const nestedT = refs.find(({ attrs, text }) => text === "T" && attrs?.enclosingFunction === "nested_concrete");
    expect(nestedT?.attrs?.isTypeParameter).toBe(false);

    const inCfg = refs.filter(({ attrs }) => attrs?.enclosingFunction === "helper" || attrs?.enclosingFunction === "cfg_all_fn");
    expect(inCfg.length).toBeGreaterThan(0);
    expect(inCfg.every(({ attrs }) => attrs?.inCfgTest === true)).toBe(true);

    const inPlainTest = refs.filter(({ attrs }) => attrs?.enclosingFunction === "plain_test_fn");
    expect(inPlainTest.length).toBeGreaterThan(0);
    expect(inPlainTest.every(({ attrs }) => attrs?.inCfgTest === false)).toBe(true);
  });

  it("fails closed on type-reference target traversal and marks parse-error files uncertain", () => {
    const engine = openRust({
      "src/lib.rs": "pub mod broken;\npub struct State;\npub fn ok(s: State) -> State { s }",
      "src/broken.rs": "pub struct Partial;\npub fn broken(s: Partial {",
    });

    const filteredByTarget = engine.query().files("src/lib.rs")
      .sites({ kind: "type-reference", target: { name: "State" } }).expect(0);
    expect([filteredByTarget.ok, filteredByTarget.count]).toEqual([false, 0]);
    expect(filteredByTarget.limits.map(({ kind }) => kind)).toContain("not-collected");

    const walkedTargets = engine.query().files("src/lib.rs")
      .sites({ kind: "type-reference" }).targets().expect(0);
    expect([walkedTargets.ok, walkedTargets.count]).toEqual([false, 0]);
    expect(walkedTargets.limits.some(({ detail, kind }) => kind === "not-collected" && detail.includes("relation:type-references"))).toBe(true);

    const brokenTypes = engine.query().files("src/broken.rs").sites({ kind: "type-reference" }).all();
    expect(brokenTypes.limits.some(({ kind }) => kind === "parse-error")).toBe(true);
    expect(brokenTypes.limits.some(({ kind }) => kind === "not-collected")).toBe(true);
    expect(engine.query().files("src/broken.rs").sites({ kind: "type-reference" }).expect(brokenTypes.items.length).ok).toBe(false);
  });
});
