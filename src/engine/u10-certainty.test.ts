import { describe, expect, it } from "@jest/globals";

import { createSnapshot, snapshotFromFiles } from "../snapshot";
import { openEngine, QueryError, typescript } from "./index";

const reviewEngine = () => openEngine(createSnapshot({
  files: {
    "tsconfig.json": "{}",
    "src/review.ts": "import { remote } from '../shared/remote'; import '../shared/absent'; function present() {} export function usesRemote() { present(); remote(); missing(); } export function clean() {}",
    "shared/remote.ts": "export function remote() {}",
  }, label: "review-certainty", source: "memory",
}), { cache: false, dependencyTypes: "installed", providers: [typescript({ globs: ["src/**/*.ts"], tsconfig: "tsconfig.json" })] });

describe("review facts exposed through narrow queries", () => {
  it("keeps syntax sites distinct from resolved checker relations", () => {
    const engine = reviewEngine();
    const inspected = engine.query().files("src/review.ts").declarations({ name: "usesRemote" })
      .sites({ kind: "call" }).targets({ kind: "calls" }).inspect();

    expect(inspected.touched.entities.filter(({ kind }) => kind === "site").map(({ certainty }) => certainty))
      .toEqual(["syntax", "syntax", "syntax"]);
    expect(inspected.touched.relations.filter(({ kind }) => kind === "calls").map(({ certainty, resolved }) => [certainty, resolved]))
      .toEqual([["compiler", true]]);
    expect(engine.graph.relations(["calls"]).map(({ certainty, resolved }) => [certainty, resolved]))
      .toEqual([["compiler", true], ["compiler", true], ["syntax", false]]);
  });

  it("limits only the selected import or symbol family and source path", () => {
    const engine = reviewEngine();
    const imports = engine.query().files("src/review.ts").imports().expect(0);
    const calls = engine.query().files("src/review.ts").declarations({ name: "usesRemote" })
      .sites({ kind: "call" }).targets({ kind: "calls" }).expect(0);
    const clean = engine.query().files("src/review.ts").declarations({ name: "clean" }).expect(1);

    expect(imports.ok).toBe(false);
    expect(imports.limits.map(({ kind, relation, targetFile }) => [kind, relation, targetFile]))
      .toEqual(expect.arrayContaining([
        ["uncaptured", "imports", "shared/remote.ts"],
        ["unresolved-import", "imports", undefined],
      ]));
    expect([calls.ok, calls.limits.map(({ kind, relation, targetFile }) => [kind, relation, targetFile])])
      .toEqual([false, [["uncaptured", "symbols", "shared/remote.ts"]]]);
    expect([clean.ok, clean.limits]).toEqual([true, []]);
  });

  it("preserves <external> package nodes, import sites, and reverse-caller provenance", () => {
    const engine = openEngine(snapshotFromFiles({
      "package.json": JSON.stringify({ dependencies: { "left-pad": "1.3.0" } }),
      "tsconfig.json": "{}",
      "src/a.ts": "import { pad } from 'left-pad'; export { pad as rePad } from 'left-pad/sub'; export const ok = 1;",
    }), { cache: false, providers: [typescript({ tsconfig: "tsconfig.json" })] });

    const externalPackages = engine.query().packages({ kind: "external", name: "left-pad" }).all().items;
    expect(externalPackages).toEqual([expect.objectContaining({
      attrs: expect.objectContaining({ external: true, packageName: "left-pad" }),
      kind: "package",
      location: { column: 1, file: "<external>", line: 1 },
      name: "left-pad",
      subkind: "external",
    })]);

    const forward = engine.query().files("src/a.ts").imports({ external: true }).inspect();
    expect(forward.result.items.map(({ name }) => name)).toEqual(["left-pad"]);
    expect(forward.touched.relations.map(({ external, kind, resolved, site }) => [kind, resolved, external, typeof site]))
      .toEqual([
        ["imports", true, true, "string"],
        ["re-exports", true, true, "string"],
      ]);

    const reverseSources = engine.query().packages({ kind: "external", name: "left-pad" }).sources({ kind: "imports" }).inspect();
    expect(reverseSources.result.items.map(({ location }) => location.file)).toEqual(["src/a.ts"]);
    expect(reverseSources.touched.relations.map(({ attrs }) => attrs?.specifier)).toEqual(["left-pad"]);

    const reverseImportedBy = engine.query().packages({ kind: "external", name: "left-pad" }).importedBy({ external: true }).all();
    expect(reverseImportedBy.items.map(({ location }) => location.file)).toEqual(["src/a.ts"]);
    expect(engine.query().files("src/a.ts").imports({ external: false }).expect(0).ok).toBe(true);
  });

  it("surfaces malformed inputErrors as scoped import parse-errors without failing unrelated families", () => {
    const engine = openEngine(snapshotFromFiles({
      "package.json": "{ invalid json",
      "tsconfig.json": "{}",
      "src/a.ts": "import { ext } from 'left-pad'; export function clean() { return 1; }",
      "src/callee.ts": "export function target() { return 1; }",
    }), { cache: false, providers: [typescript({ tsconfig: "tsconfig.json" })] });

    const imports = engine.query().files("src/a.ts").imports().expect(0);
    expect(imports.ok).toBe(false);
    expect(imports.limits).toContainEqual(expect.objectContaining({
      kind: "parse-error",
      location: { file: "package.json" },
      provider: "typescript",
      relation: "imports",
      targetFile: "package.json",
    }));

    const reverse = engine.query().files("src/callee.ts").importedBy();
    expect(reverse.expect(0).ok).toBe(false);
    expect(reverse.expect(0).limits).toContainEqual(expect.objectContaining({
      kind: "parse-error",
      location: { file: "package.json" },
      provider: "typescript",
      relation: "imports",
      targetFile: "package.json",
    }));
    expect(() => reverse.oneResult()).toThrow(QueryError);

    const clean = engine.query().files("src/a.ts").declarations({ name: "clean" }).expect(1);
    expect([clean.ok, clean.limits]).toEqual([true, []]);
  });
});
