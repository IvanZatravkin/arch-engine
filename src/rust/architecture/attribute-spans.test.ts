import { beforeAll, describe, expect, it } from "@jest/globals";
import { openEngine, rust } from "../../engine";
import { snapshotFromFiles } from "../../snapshot";
import { loadParser } from "../../engine/navigation.fixture";
import type { RustParser } from "../index";

let parser: RustParser;

beforeAll(async () => {
  parser = await loadParser();
});

const snapshot = () => snapshotFromFiles({
  "src/lib.rs": [
    "#[allow(dead_code)]",
    "pub mod child;",
    "#[allow(dead_code)]",
    "pub mod inline {",
    "    /// Item documentation.",
    "    #[allow(dead_code)]",
    "    pub struct Item;",
    "    /// Function documentation.",
    "    #[allow(dead_code)]",
    "    pub unsafe fn run() {}",
    "}",
  ].join("\n"),
  "src/child.rs": "pub fn child() {}",
});

describe("Rust attribute-anchored spans", () => {
  it("moves spans without changing declaration or containment identities", () => {
    const input = snapshot();
    const makeEngine = (attributeAnchoredSpans: boolean) => openEngine(input, {
      cache: false,
      providers: [rust({ attributeAnchoredSpans, parser, parserKey: `attribute-spans-${attributeAnchoredSpans}` })],
    });
    const keyword = makeEngine(false);
    const anchored = makeEngine(true);
    const entity = (engine: ReturnType<typeof makeEngine>, name: string) => engine.query()
      .files("src/lib.rs").declarations({ name }).one();

    const keywordChild = entity(keyword, "child");
    const anchoredChild = entity(anchored, "child");
    expect([anchoredChild.location.line, anchoredChild.location.column, anchoredChild.id, anchoredChild.attrs?.targetFile])
      .toEqual([1, 1, keywordChild.id, "src/child.rs"]);

    const keywordInline = entity(keyword, "inline");
    const anchoredInline = entity(anchored, "inline");
    expect([anchoredInline.location.line, anchoredInline.location.column, anchoredInline.id, anchoredInline.attrs?.inline])
      .toEqual([3, 1, keywordInline.id, true]);

    const keywordItem = entity(keyword, "Item");
    const anchoredItem = entity(anchored, "Item");
    expect([anchoredItem.location.line, anchoredItem.location.column, anchoredItem.id]).toEqual([5, 5, keywordItem.id]);
    expect(anchored.graph.relations(["contains"]).some(({ from, to }) => from === anchoredInline.id && to === anchoredItem.id)).toBe(true);

    const keywordRun = keyword.query().files("src/lib.rs").sites({ kind: "unsafe" }).one();
    const anchoredRun = anchored.query().files("src/lib.rs").sites({ kind: "unsafe" }).one();
    expect([keywordRun.location.line, anchoredRun.location.line, anchoredRun.location.column, anchoredRun.id])
      .toEqual([9, 8, 5, keywordRun.id]);
    expect(keyword.query().files("src/lib.rs").one().attrs?.impureBarrelLine).toBe(4);
    expect(anchored.query().files("src/lib.rs").one().attrs?.impureBarrelLine).toBe(3);
  });
});
