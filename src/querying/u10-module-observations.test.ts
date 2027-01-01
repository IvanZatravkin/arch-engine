import { Hash } from "node:crypto";
import path from "node:path";

import { describe, expect, it, jest } from "@jest/globals";

import { withArchitectureFixture } from "../testing";

import { semanticFingerprint } from "./content-evidence";
import { collectModuleObservations } from "./module-observations";
import { collectFactCatalog, createCodebaseModel, requireQuerySession, type QueryContext, sourceTreeFactsKey, sourceTreeQuery } from "./index";
import { collectImportTree, collectSourceTree } from "./source-tree";
import type { ModuleObservation } from "./typescript-evidence";

const reviewOf = (context: QueryContext) => collectSourceTree({
  ...context, includeSymbolRelations: true, includeEndPositions: true, includeTypeImportEdges: true,
});

describe("canonical module observations", () => {
  it("reads and fingerprints the full import site only when collecting review evidence", () => {
    withArchitectureFixture({
      "src/app.ts": "import './dep'; export const value = 1;",
      "src/dep.ts": "export {};",
    }, (context) => {
      const statement = requireQuerySession(context).sourceFor("src/app.ts")!.statements[0];
      const text = jest.spyOn(statement, "getText");
      const digest = jest.spyOn(Hash.prototype, "digest");
      try {
        const imports = collectImportTree(context);
        expect(imports.consumers).toMatchObject([{ consumer: "src/app.ts", target: "src/dep.ts" }]);
        expect(text).not.toHaveBeenCalled();
        expect(digest).not.toHaveBeenCalled();

        const sites = reviewOf(context).typescriptEvidence!.moduleSites;
        expect(sites).toMatchObject([{ text: "import './dep';" }]);
        expect(text).toHaveBeenCalled();
        expect(digest.mock.results).toContainEqual({ type: "return", value: sites[0].fingerprint });
      } finally {
        digest.mockRestore();
        text.mockRestore();
      }
    });
  });

  it("classifies internal, external, unclassified, local-missing with candidates, and dynamic sites", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ dependencies: { "known-package": "1" } }),
      "src/target.ts": "export {};",
      "src/entry.ts": [
        "import \"./target\";",
        "import \"known-package/subpath\";",
        "import \"unknown-package/subpath\";",
        "import type { Missing } from \"./missing\";",
        "const route: string = \"./dynamic\"; import(route);",
      ].join("\n"),
    }, (context) => {
      const review = reviewOf(context);
      const observations = review.typescriptEvidence!.moduleSites;
      const externalImports = review.externalImports!;
      const session = requireQuerySession(context);
      const modules = context.sourceModules.map((module) => ({
        ...module,
        absolutePath: path.resolve(context.rootDirectory, module.filePath),
      }));
      const files = new Map(modules.map(({ absolutePath }) => [absolutePath, session.sourceFor(absolutePath)!]));
      const ordinary = collectModuleObservations(context, modules, files);
      expect(ordinary.observations).toEqual([]);
      const imports = collectImportTree({ ...context, includeEndPositions: true });
      expect(imports.consumers).toEqual(review.consumers);
      expect(imports.unresolvedImports).toEqual(review.unresolvedImports);
      expect(imports.externalImports).toEqual(externalImports);
      const view = (site: ModuleObservation) => ({
        kind: site.kind,
        specifier: site.specifier,
        state: site.target.state,
        file: site.target.file,
        candidates: site.target.candidates,
        line: site.span.line,
        column: site.span.column,
        spanFile: site.span.file,
        start: site.span.start,
        end: site.span.end,
        text: site.text,
      });
      expect(observations.map(view)).toEqual([
        {
          kind: "import", specifier: "./target", state: "internal", file: "src/target.ts",
          candidates: undefined, line: 1, column: 1, spanFile: "src/entry.ts",
          start: 0, end: 18, text: "import \"./target\";",
        },
        {
          kind: "import", specifier: "known-package/subpath", state: "external", file: undefined,
          candidates: undefined, line: 2, column: 1, spanFile: "src/entry.ts",
          start: 19, end: 50, text: "import \"known-package/subpath\";",
        },
        {
          kind: "import", specifier: "unknown-package/subpath", state: "unclassified", file: undefined,
          candidates: undefined, line: 3, column: 1, spanFile: "src/entry.ts",
          start: 51, end: 84, text: "import \"unknown-package/subpath\";",
        },
        {
          kind: "type-import", specifier: "./missing", state: "local-missing", file: undefined,
          candidates: ["src/missing"], line: 4, column: 1, spanFile: "src/entry.ts",
          start: 85, end: 126, text: "import type { Missing } from \"./missing\";",
        },
        {
          kind: "import", specifier: "route", state: "dynamic", file: undefined,
          candidates: undefined, line: 5, column: 36, spanFile: "src/entry.ts",
          start: 162, end: 175, text: "import(route)",
        },
      ]);
      for (const { fingerprint, text } of observations) {
        // The dynamic site ends at the closing parenthesis, inside its surrounding expression statement.
        const syntax = text === "import(route)" ? { regexSpans: [], statementEnds: [] } : undefined;
        expect(fingerprint).toBe(semanticFingerprint(text, false, syntax));
      }
      expect(externalImports.map(({ packageName }) => packageName)).toEqual(["known-package", "unknown-package"]);
    });
  });

  it("retains CommonJS and explicit type-only collection while preserving default graph projection", () => {
    withArchitectureFixture({
      "src/target.ts": "export {};",
      "src/entry.ts": [
        "import type { Shape } from \"./target\";",
        "import(\"./target\");",
        "const value = require(\"./target\");",
        "export type { Shape } from \"./target\";",
      ].join(" "),
    }, (context) => {
      const observations = reviewOf(context).typescriptEvidence!.moduleSites;
      // Observations follow source order; moduleEdges below keep the syntax-category order.
      expect(observations.map(({ kind, specifier }) => [kind, specifier])).toEqual([
        ["type-import", "./target"],
        ["import", "./target"],
        ["import", "./target"],
        ["type-import", "./target"],
      ]);
      const model = createCodebaseModel(collectFactCatalog(context, [sourceTreeQuery]));
      expect(model.moduleEdges.toArray().map(({ kind }) => kind)).toEqual(["import", "re-export", "dynamic-import", "require"]);
      expect(model.facts.read(sourceTreeFactsKey)[0]).not.toHaveProperty("typescriptEvidence");
    });
  });

  it("preserves externalImports, inputErrors, candidates, and shadowed require call sites in review mode", () => {
    withArchitectureFixture({
      "package.json": "{ invalid json",
      "src/dep.ts": "export const x = 1;",
      "src/a.ts": [
        "import { ext } from \"left-pad\";",
        "import type { T } from \"./missing\";",
        "export function run(require: (id: string) => unknown) { return require(\"./shadow\"); }",
        "export const real = require(\"./dep\");",
      ].join("\n"),
    }, (context) => {
      const facts = collectSourceTree({
        ...context,
        collectCommonJs: true,
        includeEndPositions: true,
        includeSymbolRelations: true,
        includeTypeImportEdges: true,
      });
      expect(facts.externalImports?.map(({ packageName }) => packageName)).toEqual(["left-pad"]);
      expect(facts.inputErrors?.map(({ filePath }) => filePath)).toEqual(["package.json"]);
      expect(facts.consumers.map(({ kind, specifier, target }) => ({ kind, specifier, target }))).toEqual([
        { kind: "require", specifier: "./dep", target: "src/dep.ts" },
      ]);
      expect(facts.typescriptEvidence?.moduleSites).toEqual(expect.arrayContaining([
        expect.objectContaining({
          kind: "type-import",
          specifier: "./missing",
          target: expect.objectContaining({ state: "local-missing", candidates: ["src/missing"] }),
        }),
        expect.objectContaining({
          kind: "import",
          specifier: "./dep",
          target: expect.objectContaining({ state: "internal", file: "src/dep.ts" }),
        }),
      ]));
      expect(facts.typescriptEvidence?.moduleSites.some(({ specifier }) => specifier === "./shadow")).toBe(false);
      expect(facts.typescriptEvidence?.symbolSites).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "call", operand: "require", requireIsShadowed: true }),
      ]));
    });
  });

  it("keeps strict unresolved and package metadata failures on the existing resolution path", () => {
    withArchitectureFixture({ "src/entry.ts": "import \"./missing\";" }, (context) => {
      expect(() => collectFactCatalog({ ...context, strict: true }, [sourceTreeQuery])).toThrow(/internal import '\.\/missing'/u);
    });
    withArchitectureFixture({ "package.json": "{ invalid", "src/entry.ts": "export {};" }, (context) => {
      expect(() => collectFactCatalog({ ...context, strict: true }, [sourceTreeQuery])).toThrow(SyntaxError);
    });
  });

  it("resolves workspace package imports and propagates malformed pnpm-workspace.yaml into inputErrors", () => {
    withArchitectureFixture({
      "pnpm-workspace.yaml": "packages:\n  - \"packages/*\"\n",
      "packages/a/package.json": JSON.stringify({ name: "@ws/a" }),
      "packages/a/src/index.ts": "import { value } from \"@ws/b\"; export const result = value;",
      "packages/b/package.json": JSON.stringify({ name: "@ws/b", exports: { ".": "./src/index.ts" } }),
      "packages/b/src/index.ts": "export const value = 1;",
    }, (context) => {
      const entryFile = path.resolve(context.rootDirectory, "packages/a/src/index.ts");
      const targetFile = path.resolve(context.rootDirectory, "packages/b/src/index.ts");
      const session = requireQuerySession(context);
      const [literal] = session.sourceFor(entryFile)!.imports;
      const [symbol] = session.symbols([literal]);
      const [declaration] = session.symbolDeclarations([symbol!])[0];
      expect(declaration?.getSourceFile().fileName).toBe(targetFile);

      const facts = collectSourceTree(context);
      expect(facts.consumers).toEqual([
        expect.objectContaining({
          consumer: "packages/a/src/index.ts",
          kind: "import",
          specifier: "@ws/b",
          target: "packages/b/src/index.ts",
          typeOnly: false,
        }),
      ]);
      expect(facts.externalImports).toBeUndefined();
      expect(facts.inputErrors).toBeUndefined();
    }, { sourceRoots: ["packages/a/src", "packages/b/src"] });

    withArchitectureFixture({
      "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
      "pnpm-workspace.yaml": "packages: [\"packages/*\"",
      "packages/a/package.json": JSON.stringify({ name: "@ws/a" }),
      "packages/a/src/index.ts": "import \"@ws/b\";",
      "packages/b/package.json": JSON.stringify({ name: "@ws/b", exports: { ".": "./src/index.ts" } }),
      "packages/b/src/index.ts": "export const value = 1;",
    }, (context) => {
      const facts = collectSourceTree(context);
      expect(facts.inputErrors).toEqual([
        { detail: expect.any(String), filePath: "pnpm-workspace.yaml" },
      ]);
      expect(facts.consumers).toEqual([]);
    }, { sourceRoots: ["packages/a/src", "packages/b/src"] });
  });

  it("keeps a literal # in a specifier as part of its captured file name", () => {
    withArchitectureFixture({
      "src/a#x.ts": "export const value = 1;",
      "src/entry.ts": "import { value } from \"./a#x\"; export const result = value;",
    }, (context) => {
      const observations = reviewOf(context).typescriptEvidence!.moduleSites;
      expect(observations.map(({ target }) => target)).toEqual([{ state: "internal", file: "src/a#x.ts" }]);
    });
  });

  it("applies baseUrl before the paths origin for local missing candidates", () => {
    withArchitectureFixture({
      "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: "src", paths: { "@/*": ["lib/*"] } } }),
      "src/app.ts": "import '@/x';",
    }, (context) => {
      expect(reviewOf(context).typescriptEvidence!.moduleSites.map(({ target }) => target)).toEqual([
        { state: "local-missing", candidates: ["src/lib/x"], reason: "tsconfig paths: @/*" },
      ]);
    });
  });

  it("names the member directories of an ambiguous workspace package as sorted candidates", () => {
    withArchitectureFixture({
      "pnpm-workspace.yaml": "packages:\n  - \"packages/*\"\n",
      "packages/two/package.json": JSON.stringify({ name: "dup" }),
      "packages/one/package.json": JSON.stringify({ name: "dup" }),
      "src/entry.ts": "import \"dup\";",
    }, (context) => {
      const observations = reviewOf(context).typescriptEvidence!.moduleSites;
      expect(observations.map(({ target }) => target)).toEqual([{
        state: "local-missing",
        candidates: ["packages/one", "packages/two"],
        reason: "ambiguous workspace package dup",
      }]);
    });
  });
});
