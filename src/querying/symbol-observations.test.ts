import { describe, expect, it } from "@jest/globals";
import { openEngine, typescript } from "../engine/open";
import { snapshotFromFiles } from "../snapshot";
import { sourceTreeFactsKey, type ReviewSourceTree } from "./index";

describe("symbol observations for uninstalled packages", () => {
  it("attributes a use of an import whose package is not installed to that package, and nothing in a function without one", () => {
    const engine = openEngine(snapshotFromFiles({
      "src/uses.ts": [
        "import { z } from \"zod\";",
        "export function use() { return z.string(); }",
        "export function plain() { return 1; }",
      ].join("\n"),
    }), { providers: [typescript({ mode: "review" })] });
    const tree: ReviewSourceTree = engine.facts(sourceTreeFactsKey)[0]!;
    const { symbolSites, declarations } = tree.typescriptEvidence!;
    const owner = (name: string) => declarations.find(({ ref }) => ref.name === name)!.ref;
    const packaged = symbolSites.filter(({ externalPackage }) => externalPackage !== undefined);
    expect(packaged).toEqual([expect.objectContaining({
      owner: owner("use"), externalPackage: "zod",
    })]);
    const plain = owner("plain");
    expect(symbolSites.filter((site) => site.owner?.start === plain.start)).toEqual([]);
  });
});
