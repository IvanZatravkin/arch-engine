import { describe, expect, it } from "@jest/globals";

import { withArchitectureFixture } from "../../testing";
import { createPackageSurfaceQuery } from "./index";

describe("package export losses", () => {
  it("retains missing named exports and empty namespace declarations on the entry fact", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: { ".": "./index.ts" } }),
      "src/index.ts": "export { Container } from 'pixi.js'; export * as helpers from './helpers'; " +
        "export { default } from 'missing-default'; export { missingMid } from './mid';",
      "src/helpers.ts": "import { Y } from 'missing-helpers'; export { Y };",
      "src/mid.ts": "export { missingMid } from 'missing-mid';",
    }, (context) => {
      const [fact] = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context);
      expect(fact.entries[0]?.incomplete).toEqual(expect.arrayContaining([
        "Container resolves to no declaration",
        "default resolves to no declaration",
        "src/index.ts re-exports missing name missingMid from ./mid",
        "helpers.Y resolves to no declaration",
      ]));
    });
  });

  const incompleteOf = (files: Record<string, string>): readonly string[] | undefined => {
    let incomplete: readonly string[] | undefined;
    withArchitectureFixture({ "package.json": JSON.stringify({ exports: { ".": "./index.ts" } }), ...files }, (context) => {
      incomplete = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context)[0].entries[0]?.incomplete;
    });
    return incomplete;
  };

  it("reads a namespace re-export under its exported name", () => {
    expect(incompleteOf({
      "src/index.ts": "export * as tools from './tools';",
      "src/tools.ts": "export const hammer = 1;",
    })).toBeUndefined();
  });

  it("does not carry a default re-export through export star", () => {
    expect(incompleteOf({
      "src/index.ts": "export * from './more';",
      "src/more.ts": "export { default } from 'absent-default'; export * from 'absent-star';",
    })).toEqual(["src/more.ts has an unresolved re-export absent-star"]);
  });

  it("reports only the losses on the chain of a named re-export", () => {
    expect(incompleteOf({
      "src/index.ts": "export { kept, gone } from './mid';",
      "src/mid.ts": "export * from './leaf';",
      "src/leaf.ts": "export const kept = 1; export * from 'absent-leaf'; export { unexposed } from './empty';",
      "src/empty.ts": "export {};",
    })).toEqual([
      "gone resolves to no declaration",
      "src/index.ts re-exports missing name gone from ./mid",
      "src/leaf.ts has an unresolved re-export absent-leaf",
    ]);
  });

  it("reports an unresolved named or namespace re-export once, by its exposed name", () => {
    expect(incompleteOf({
      "src/index.ts": "export { Widget } from 'absent-library'; export * as space from 'absent-space';",
    })).toEqual(["Widget resolves to no declaration", "space resolves to no declaration"]);
  });

  it("reports missing declarations reached through export-star chains", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: { ".": "./index.ts" } }),
      "src/index.ts": "export * from './middle';",
      "src/middle.ts": "export { Missing } from './source';",
      "src/source.ts": "export {};",
    }, (context) => {
      const [fact] = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context);
      expect(fact.entries[0]?.incomplete).toContain("Missing resolves to no declaration");
    });
  });

  it("does not expose a star loss shadowed by the entry or leak the default name", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: { ".": "./index.ts" } }),
      "src/index.ts": "export * from './middle'; export const Shadowed = true;",
      "src/middle.ts": "export { Shadowed, default } from './source';",
      "src/source.ts": "export {};",
    }, (context) => {
      const [fact] = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context);
      expect(fact.entries[0]?.incomplete).toBeUndefined();
    });
  });

  it("does not traverse a namespace shadowed by a local value reached through export star", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: { ".": "./index.ts" } }),
      "src/index.ts": "export * from './middle'; export const helpers = true;",
      "src/middle.ts": "export * as helpers from './helpers';",
      "src/helpers.ts": "export { Missing } from './source';",
      "src/source.ts": "export {};",
    }, (context) => {
      const [fact] = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context);
      expect(fact.entries[0]?.incomplete).toBeUndefined();
    });
  });
});
