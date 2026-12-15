import { describe, expect, it } from "@jest/globals";

import { defineFactKey, type ReviewSourceTree, sourceTreeFactsKey } from "../querying";
import { snapshotFromFiles } from "../snapshot";
import { withArchitectureFixture } from "../testing";
import { loadParser } from "./navigation.fixture";
import { openEngine, rust, typescript } from "./open";

describe("TypeScript provider excludePaths", () => {
  it("excludes glob matches from modules and compiler resolution", () => {
    const engine = openEngine(snapshotFromFiles({
      "src/a.ts": "import { hidden } from './b.gen'; export const value = hidden;",
      "src/b.gen.ts": "export const hidden = 1;",
    }), { providers: [typescript({ mode: "review", excludePaths: ["**/*.gen.ts"] })] });

    const facts = engine.facts(sourceTreeFactsKey)[0];
    expect(facts?.modules.map(({ filePath }) => filePath)).toEqual(["src/a.ts"]);
    expect(facts?.unresolvedImports?.map(({ specifier }) => specifier) ?? []).toEqual(["./b.gen"]);
  });
});

describe("TypeScript import evidence", () => {
  const tsconfig = "tsconfig.json";

  it("keeps imports and reports omitted symbol families even after caching a full collection", () => {
    const snapshot = snapshotFromFiles({
      [tsconfig]: "{}",
      "a.ts": "import { f } from './b'; f();",
      "b.ts": "export function f() {}",
    });
    const full = openEngine(snapshot, { providers: [typescript({ tsconfig })] });
    expect(full.query().sites({ kind: "call" }).all().items.map(({ text }) => text)).toEqual(["f"]);
    const engine = openEngine(snapshot, { providers: [typescript({ tsconfig, includeSymbolRelations: false })] });
    expect(engine.query().files("a.ts").imports().one().name).toBe("b.ts");
    expect(engine.facts(sourceTreeFactsKey)[0]?.symbolRelations).toBeUndefined();
    const calls = engine.query().sites({ kind: "call" }).expect(0);
    expect([calls.count, calls.ok, calls.limits.map(({ kind }) => kind)]).toEqual([0, false, ["not-collected", "dependency-types-off"]]);
  });

  it("isolates the import graph from semantic facts and from edits to the same snapshot paths", () => {
    const files = {
      [tsconfig]: "{}",
      "a.ts": "export type T = import('./b').B; export * from './c';",
      "b.ts": "export interface B {}",
      "c.ts": "import 'missing'; function run(require: Function) { require('./shadowed'); }",
    };
    const snapshot = snapshotFromFiles(files);
    const standard = openEngine(snapshot, { providers: [typescript({ tsconfig })] });
    const providers = [typescript({ tsconfig, mode: "imports" })];
    const graph = openEngine(snapshot, { providers });
    const fromA = graph.query().files("a.ts");
    expect(fromA.imports({ typeOnly: true }).one().name).toBe("b.ts");
    expect(fromA.reachable({ external: true, typeOnly: false }).expect(2)).toMatchObject({
      count: 2, ok: false, limits: [expect.objectContaining({ kind: "unresolved-import", location: expect.objectContaining({ file: "c.ts" }) })],
    });
    expect(graph.graph.relations(["imports", "re-exports"])).toEqual(standard.graph.relations(["imports", "re-exports"]));
    expect(graph.query().files("c.ts").imports().expect(0).ok).toBe(true);
    expect(graph.facts(sourceTreeFactsKey)).toEqual([]);
    expect(fromA.declarations().expect(0)).toMatchObject({ ok: false, limits: expect.arrayContaining([expect.objectContaining({ kind: "not-collected" })]) });
    const edited = openEngine(snapshotFromFiles({ ...files, "a.ts": "import './b';" }), { providers });
    expect(edited.query().files("a.ts").imports({ typeOnly: false }).one().name).toBe("b.ts");
    expect(() => typescript({ tsconfig, mode: "imports", includeSymbolRelations: true })).toThrow(/symbol relations/);
  });

  it("keeps selected JSON targets and reports missing absolute paths as local failures", () => {
    const engine = openEngine(snapshotFromFiles({
      [tsconfig]: "{}",
      "src/main.ts": "require('./data.json'); require('/no-such-file.js');",
      "src/data.json": "{}",
    }), { providers: [typescript({ tsconfig, mode: "imports", globs: ["src/**/*.{ts,json}"] })] });
    const imports = engine.query().files("src/main.ts").imports().all();
    expect(imports.items.map(({ location }) => location.file)).toEqual(["src/data.json"]);
    expect(imports.limits).toMatchObject([{ kind: "unresolved-import", detail: "import '/no-such-file.js' did not resolve" }]);
  });

  it("follows nested ambient imports and re-exports, including bare type dependencies", () => {
    const engine = openEngine(snapshotFromFiles({
      [tsconfig]: "{}",
      "ambient.ts": "declare module 'x' { import type { A } from './a'; export * from './b'; import type { B } from 'missing'; }",
      "a.ts": "export interface A {}",
      "b.ts": "export const b = 1;",
    }), { providers: [typescript({ tsconfig, includeSymbolRelations: false })] });
    const ambient = engine.query().files("ambient.ts");
    expect(ambient.imports().all().items.map(({ name }) => name).sort()).toEqual(["a.ts", "b.ts"]);
    const bare = ambient.imports({ external: true, typeOnly: true }).all();
    expect(bare.items.map(({ name }) => name)).toEqual(["missing"]);
    expect(bare.limits).toMatchObject([{ kind: "unresolved-import", detail: expect.stringContaining("'missing'") }]);
  });

  it("keeps directive and declaration gaps local to the selected import population", () => {
    const engine = openEngine(snapshotFromFiles({
      [tsconfig]: "{}",
      "src/refs.ts": [
        "/// <reference path='./other.ts' />",
        "/// <reference types='some-types' />",
        "/// <reference lib='dom' />",
        "/// <amd-dependency path='amd' />",
      ].join("\n"),
      "src/other.ts": "export {};",
      "src/api.d.ts": "import 'hidden';",
      "elsewhere.d.ts": "import 'ignored';",
    }), { providers: [typescript({ tsconfig, globs: ["src/**/*.ts"] })] });
    const imports = (file: string) => engine.query().files(file).imports().expect(0);
    expect(imports("src/other.ts").ok).toBe(true);
    expect(imports("src/**").limits.map(({ location }) => location?.file).sort())
      .toEqual(["src/api.d.ts", "src/refs.ts", "src/refs.ts", "src/refs.ts", "src/refs.ts"]);
    expect(imports("src/refs.ts").limits.map(({ detail }) => detail))
      .toEqual(["./other.ts", "some-types", "dom", "amd"].map((name) => expect.stringContaining(`'${name}'`)));
    expect(imports("src/api.d.ts").ok).toBe(false);
    for (const file of ["src/refs.ts", "src/api.d.ts"]) {
      const sites = engine.query().files(file).sites({ kind: "import" }).expect(0);
      expect([sites.count, sites.ok]).toEqual([0, false]);
      expect(sites.limits).toContainEqual(expect.objectContaining({ kind: "not-collected", location: expect.objectContaining({ file }) }));
    }
  });

  it("retains declaration gaps when only another language contributed a module", async () => {
    const engine = openEngine(snapshotFromFiles({
      [tsconfig]: "{}",
      "src/api.d.ts": "import 'hidden';",
      "src/lib.rs": "pub fn f() {}",
    }), { providers: [typescript({ tsconfig }), rust({ parser: await loadParser() })] });
    const mixed = engine.query().files("src/**");
    expect(mixed.all().items.map(({ name }) => name)).toEqual(["lib.rs"]);
    expect(mixed.imports().expect(0)).toMatchObject({
      ok: false, limits: [{ kind: "not-collected", provider: "typescript", location: { file: "src/api.d.ts" } }],
    });
    expect(engine.query().files("src/*.rs").imports().expect(0).ok).toBe(true);
    expect(mixed.files("src/*.d.ts").imports().expect(0).ok).toBe(false);
    expect(mixed.provider("rust").imports().expect(0).ok).toBe(true);
  });

  it("qualifies only steps that traverse the unresolved package site", () => {
    const engine = openEngine(snapshotFromFiles({
      [tsconfig]: "{}",
      "a.ts": "import './b';",
      "b.ts": "import type { X } from 'missing';",
    }), { providers: [typescript({ tsconfig, includeSymbolRelations: false })] });
    const a = engine.query().files("a.ts");
    const b = engine.query().files("b.ts");
    const types = { external: true, typeOnly: true };
    const runtime = { external: true, typeOnly: false };
    expect(a.imports().one().name).toBe("b.ts");
    expect(b.sites({ kind: "import" }).one().text).toBe("missing");
    expect(b.imports(runtime).expect(0).ok).toBe(true);
    expect(a.reachable(runtime).expect(1).ok).toBe(true);
    const gap = { kind: "unresolved-import", typeOnly: true, location: { file: "b.ts" } };
    expect(b.imports(types).expect(1)).toMatchObject({ count: 1, ok: false, limits: [gap] });
    expect(a.reachable({ external: true }).expect(2)).toMatchObject({ count: 2, ok: false, limits: [gap] });
    const pkg = engine.query().packages({ kind: "external", name: "missing" });
    expect(pkg.importedBy(runtime).expect(0).ok).toBe(true);
    expect(pkg.importedBy(types).expect(1)).toMatchObject({ count: 1, ok: false, limits: [gap] });
  });

  it("flags only undeclared and unresolvable installed specifiers even when package names coincide", () => {
    withArchitectureFixture({
      [tsconfig]: JSON.stringify({ compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext" } }),
      "package.json": JSON.stringify({ dependencies: { pkg: "1" } }),
      "src/main.ts": "import 'node:fs'; import 'pkg'; import 'pkg/private'; import 'extra';",
      "node_modules/pkg/package.json": JSON.stringify({ exports: { ".": "./index.js" } }),
      "node_modules/pkg/index.js": "throw Error('never run');",
      "node_modules/pkg/private.js": "export {};",
      "node_modules/extra/index.js": "export {};",
    }, ({ files }) => {
      const engine = openEngine(files, { providers: [typescript({ tsconfig })] });
      const imports = engine.query().files("src/main.ts").imports({ external: true }).all();
      expect(imports.items.map(({ name }) => name).sort()).toEqual(["extra", "node:fs", "pkg"]);
      expect(imports.limits.map(({ detail }) => detail))
        .toEqual([expect.stringContaining("'pkg/private'"), expect.stringContaining("'extra'")]);
    });
  });
});

describe("TypeScript provider review-evidence gating", () => {
  const snapshot = snapshotFromFiles({ "tsconfig.json": "{}", "src/a.ts": "export class Widget {}" });

  it("populates typescriptEvidence in review mode only", () => {
    const evidenceOf = (mode?: "review"): ReviewSourceTree | undefined => openEngine(snapshot, {
      cache: false, providers: [typescript({ mode, tsconfig: "tsconfig.json" })],
    }).facts(sourceTreeFactsKey)[0];

    expect(evidenceOf()).not.toHaveProperty("typescriptEvidence");
    expect(evidenceOf()?.declarations.length).toBeGreaterThan(0);
    expect(evidenceOf("review")?.typescriptEvidence?.declarations.map(({ ref }) => ref.name)).toEqual(["Widget"]);
  });

  it("keeps declaration identities available to extensions in standard mode", () => {
    const key = defineFactKey<string | undefined>("provider-gating-declaration");
    const engine = openEngine(snapshot, {
      providers: [typescript({
        tsconfig: "tsconfig.json",
        extensions: [{
          key,
          collect: (context) => [context.typescript?.declarationAt(
            context.typescript.sourceFor("src/a.ts")?.statements[0],
          )?.qualifiedName],
        }],
      })],
    });

    expect(engine.facts(key)).toEqual(["Widget"]);
  });
});
