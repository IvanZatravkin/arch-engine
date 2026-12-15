import { describe, expect, it } from "@jest/globals";

import { withArchitectureFixture } from "../testing";

import { collectFactCatalog, createCodebaseModel, sourceTreeQuery, type QueryContext } from "./index";

// A false loader call can appear only in unresolvedImports, outside the resolved edge list.
const modelWithResolvedImports = (context: QueryContext) => {
  const model = createCodebaseModel(collectFactCatalog(context, [sourceTreeQuery]));
  expect(model.facts.read(sourceTreeQuery.key)[0].unresolvedImports).toEqual([]);
  return model;
};

describe("module import relations", () => {
  it.each([
    { extension: "ts", allowJs: false }, { extension: "js", allowJs: false }, { extension: "js", allowJs: true },
  ])("resolves require per call in $extension with allowJs=$allowJs", ({ extension, allowJs }) => {
    withArchitectureFixture({
      "src/value.ts": "export const value = 1;",
      "src/ambient.d.ts": "declare function require(name: string): unknown;",
      [`src/consumer.${extension}`]: `
        export {};
        require("./value");
        function parameter(require) { require("./parameter"); }
        { const require = (name) => name; require("./block"); }
        { const { require } = { require: (name) => name }; require("./destructure"); }
        { const [{ renamed: require }] = [{ renamed: (name) => name }]; require("./array"); }
        function nested() { function require(name) { return name; } require("./function"); }
        function hoisted() { require("./hoisted"); if (false) { var require; } }
        try {} catch (require) { require("./catch"); }
        const named = function require() { return require("./named"); };
        const namedClass = class require { method() { return require("./class-name"); } };
        { class require {} require("./class"); }
        for (const require of []) { require("./loop"); }
        switch (0) { case 1: const require = (name) => name; require("./switch"); }
        function defaults(value = require("./value")) { var require; return value; }
        require("./value");
      `,
    }, (context) => {
      context.project.compilerOptions.set({ allowJs });
      const model = modelWithResolvedImports(context);
      expect(model.moduleEdges.toArray().map(({ specifier, target }) => ({ specifier, target }))).toEqual([
        { specifier: "./value", target: "src/value.ts" },
        { specifier: "./value", target: "src/value.ts" },
        { specifier: "./value", target: "src/value.ts" },
      ]);
    });
  });

  it.each(["ts", "mjs"])("follows Node-created require in %s without following local lookalikes", (extension) => {
    withArchitectureFixture({
      "src/value.ts": "export const value = 1;",
      [`src/consumer.${extension}`]: `
        import { createRequire as make } from "node:module";
        import * as Module from "module";
        function load() {
          const require = make(__filename);
          function nested(require) { require("./shadow"); }
          return require("./value");
        }
        function other(make) { const require = make(__filename); return require("./local"); }
        const require = Module.createRequire(import.meta.url);
        require("./value");
      `,
    }, (context) => {
      context.project.compilerOptions.set({ allowJs: false });
      const model = modelWithResolvedImports(context);
      expect(model.moduleEdges.toArray().map(({ target }) => target)).toEqual(["src/value.ts", "src/value.ts"]);
    });
  });

  it("follows createRequire imported with CommonJS destructuring and TypeScript import-equals", () => {
    withArchitectureFixture({
      "src/value.ts": "export const value = 1;",
      "src/main.cjs": `
        const { createRequire: make } = require("node:module");
        function load() { const require = make(__filename); return require("./value"); }
      `,
      "src/main.cts": `
        import Module = require("module");
        function load() { const require = Module.createRequire(__filename); return require("./value"); }
      `,
    }, (context) => {
      const model = createCodebaseModel(collectFactCatalog(context, [sourceTreeQuery]));
      expect(model.moduleEdges.toArray().map(({ consumer, target }) => [consumer, target])).toEqual([
        ["src/main.cjs", "src/value.ts"],
        ["src/main.cts", "src/value.ts"],
      ]);
    });
  });

  it("reads import-equals literals through syntax and excludes explicit type-only relations from runtime", () => {
    withArchitectureFixture({
      "src/value.ts": "export class Value {}",
      "src/consumer.ts": `
        import type Shape = require("./value");
        import Runtime = require( /* loader */ "./\\u0076alue" );
        export type T = Shape.Value;
        export const value = Runtime.Value;
      `,
    }, (context) => {
      const model = createCodebaseModel(collectFactCatalog(context, [sourceTreeQuery]));
      expect(model.moduleEdges.toArray().map(({ kind, specifier, target, typeOnly }) => ({ kind, specifier, target, typeOnly }))).toEqual([
        { kind: "require", specifier: "./value", target: "src/value.ts", typeOnly: true },
        { kind: "require", specifier: "./value", target: "src/value.ts", typeOnly: false },
      ]);
      expect(model.moduleEdges.runtime().toArray().map(({ line }) => line)).toEqual([3]);
      const esmOnly = createCodebaseModel(collectFactCatalog({ ...context, collectCommonJs: false }, [sourceTreeQuery]));
      expect(esmOnly.moduleEdges.toArray()).toEqual([]);
    });
  });

  it.each([false, true])("retains Node wrapper require through no-op var redeclarations with allowJs=%s", (allowJs) => {
    withArchitectureFixture({
      "tsconfig.json": JSON.stringify({ compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext", allowJs } }),
      "src/value.cts": "export const value = 1;",
      "src/common.cjs": "var require; require('./value.cjs');",
      "src/common.js": "var require; require('./value.cjs');",
      "src/common.cts": "var require; require('./value.cjs');",
      "src/module.mjs": "var require; require('./value.cjs');",
      "src/namespace.cts": "namespace Local { var require: (name: string) => string; require = (name) => name; export const value = require('./missing'); }",
    }, (context) => {
      const model = modelWithResolvedImports(context);
      expect(model.moduleEdges.toArray().map(({ consumer, target }) => ({ consumer, target }))).toEqual([
        { consumer: "src/common.cjs", target: "src/value.cts" },
        { consumer: "src/common.cts", target: "src/value.cts" },
        { consumer: "src/common.js", target: "src/value.cts" },
      ]);
    });
  });

  it.each([false, true])("excludes imported require bindings with allowJs=%s", (allowJs) => {
    withArchitectureFixture({
      "src/loader.ts": "export const loader = (name: string) => name; export default loader;",
      "src/default.js": "import require from './loader'; require('./missing');",
      "src/named.js": "import { loader as require } from './loader'; require('./missing');",
      "src/namespace.js": "import * as require from './loader'; require('./missing');",
      "src/equals.ts": "import require = require('./loader'); require('./missing');",
    }, (context) => {
      context.project.compilerOptions.set({ allowJs });
      const model = modelWithResolvedImports(context);
      expect(model.moduleEdges.toArray().map(({ consumer, kind, target }) => ({ consumer, kind, target }))).toEqual([
        { consumer: "src/default.js", kind: "import", target: "src/loader.ts" },
        { consumer: "src/equals.ts", kind: "require", target: "src/loader.ts" },
        { consumer: "src/named.js", kind: "import", target: "src/loader.ts" },
        { consumer: "src/namespace.js", kind: "import", target: "src/loader.ts" },
      ]);
    });
  });

  it("resolves each syntax with its compiler import mode, including dynamic import from CommonJS", () => {
    withArchitectureFixture({
      "tsconfig.json": JSON.stringify({ compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext", target: "ES2022" } }),
      "package.json": JSON.stringify({ name: "mode-fixture", type: "module", exports: {
        ".": { import: "./src/esm.mjs", require: "./src/cjs.cjs" },
      } }),
      "src/esm.mts": "export const value = 1;",
      "src/cjs.cts": "export const value = 2;",
      "src/consumer.cts": "import { value } from 'mode-fixture'; export { value as again } from 'mode-fixture'; import Common = require('mode-fixture'); const loaded = require('mode-fixture'); import('mode-fixture'); export { value, Common, loaded };",
      "src/consumer.mts": "import { value } from 'mode-fixture'; export { value as again } from 'mode-fixture'; import Common = require('mode-fixture'); import('mode-fixture'); export { value, Common };",
      "src/types.cts": "import type { value } from 'mode-fixture' with { 'resolution-mode': 'import' }; export type T = typeof value;",
    }, (context) => {
      const model = createCodebaseModel(collectFactCatalog(context, [sourceTreeQuery]));
      expect(model.moduleEdges.toArray().map(({ consumer, kind, target, typeOnly }) => ({ consumer, kind, target, typeOnly }))).toEqual([
        { consumer: "src/consumer.cts", kind: "import", target: "src/cjs.cts", typeOnly: false },
        { consumer: "src/consumer.cts", kind: "re-export", target: "src/cjs.cts", typeOnly: false },
        { consumer: "src/consumer.cts", kind: "dynamic-import", target: "src/esm.mts", typeOnly: false },
        { consumer: "src/consumer.cts", kind: "require", target: "src/cjs.cts", typeOnly: false },
        { consumer: "src/consumer.cts", kind: "require", target: "src/cjs.cts", typeOnly: false },
        { consumer: "src/consumer.mts", kind: "import", target: "src/esm.mts", typeOnly: false },
        { consumer: "src/consumer.mts", kind: "re-export", target: "src/esm.mts", typeOnly: false },
        { consumer: "src/consumer.mts", kind: "dynamic-import", target: "src/esm.mts", typeOnly: false },
        { consumer: "src/consumer.mts", kind: "require", target: "src/cjs.cts", typeOnly: false },
        { consumer: "src/types.cts", kind: "import", target: "src/esm.mts", typeOnly: true },
      ]);
      expect(model.exports.filter(({ sourceFile, exportedName }) =>
        sourceFile === "src/consumer.mts" && exportedName === "again",
      ).toArray()).toEqual([
        expect.objectContaining({ target: { filePath: "src/esm.mts", kind: "variable", name: "value" } }),
      ]);
    });
  });

  it("preserves Node package-import names rather than stripping their leading hash as a resource fragment", () => {
    withArchitectureFixture({
      "tsconfig.json": JSON.stringify({ compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext" } }),
      "package.json": JSON.stringify({ name: "imports-fixture", imports: { "#value": "./src/value.cjs" } }),
      "src/value.cts": "export const value = 1;",
      "src/consumer.cts": "import(\"#value\"); const value = require(\"#value\"); export { value };",
    }, (context) => {
      const model = createCodebaseModel(collectFactCatalog(context, [sourceTreeQuery]));
      expect(model.moduleEdges.toArray().map(({ kind, specifier, target }) => ({ kind, specifier, target }))).toEqual([
        { kind: "dynamic-import", specifier: "#value", target: "src/value.cts" },
        { kind: "require", specifier: "#value", target: "src/value.cts" },
      ]);
    });
  });

  it("retains resource-query resolution and rejects unresolved package-local imports", () => {
    withArchitectureFixture({
      "src/value.ts": "export const value = 1;",
      "src/consumer.ts": "import value from './value?raw'; import('./value#fragment');",
    }, (context) => {
      const model = createCodebaseModel(collectFactCatalog(context, [sourceTreeQuery]));
      expect(model.moduleEdges.toArray().map(({ specifier, target }) => ({ specifier, target }))).toEqual([
        { specifier: "./value?raw", target: "src/value.ts" },
        { specifier: "./value#fragment", target: "src/value.ts" },
      ]);
    });
    withArchitectureFixture({ "src/consumer.ts": "import('#missing');" }, (context) => {
      for (const collectCommonJs of [false, true]) {
        expect(() => collectFactCatalog({ ...context, collectCommonJs, strict: true }, [sourceTreeQuery])).toThrow(/internal import '#missing'/u);
      }
    });
  });

  it.each([
    "with ({}) { require('./value'); }",
    "function run() { 'use\\x20strict'; { function require(name) { return name; } } return require('./value'); }",
    "if (true) function require(name) { return name; } require('./value');",
  ])("exposes unsupported JavaScript binding analysis for %s", (source) => {
    withArchitectureFixture({ "src/consumer.js": source, "src/value.ts": "export {};" }, (context) => {
      expect(() => collectFactCatalog(context, [sourceTreeQuery])).toThrow(/Cannot analyze require binding/u);
      const esmOnly = createCodebaseModel(collectFactCatalog({ ...context, collectCommonJs: false }, [sourceTreeQuery]));
      expect(esmOnly.files.toArray().map(({ filePath }) => filePath)).toEqual(["src/consumer.js", "src/value.ts"]);
      expect(esmOnly.moduleEdges.toArray()).toEqual([]);
    });
  });

  it.each([false, true])("rejects ambiguous Annex B calls with allowJs=%s while preserving strict calls", (allowJs) => {
    const body = "function run() { { function require(name) { return name; } require('./shadowed'); } return require('./value'); }";
    for (const prefix of ["", "'another directive'; 'use strict';"]) {
      withArchitectureFixture({ "src/consumer.cjs": prefix + body, "src/value.ts": "export const value = 1;" }, (context) => {
        context.project.compilerOptions.set({ allowJs });
        const collect = () => modelWithResolvedImports(context);
        if (!prefix) expect(collect).toThrow(/Annex B scope/u);
        else expect(collect().moduleEdges.toArray()).toEqual([
          expect.objectContaining({ consumer: "src/consumer.cjs", kind: "require", target: "src/value.ts" }),
        ]);
      });
    }
  });

  it.each([
    { extension: "mjs", prefix: "", bodyPrefix: "" },
    { extension: "js", prefix: "export {};", bodyPrefix: "" },
    { extension: "ts", prefix: "", bodyPrefix: "" },
    { extension: "js", prefix: "", bodyPrefix: "'use strict';" },
  ])("retains strict block bindings in $extension with $prefix $bodyPrefix", ({ extension, prefix, bodyPrefix }) => {
    withArchitectureFixture({
      [`src/consumer.${extension}`]: `${prefix} function run() { ${bodyPrefix} { function require(name) { return name; } require('./shadowed'); } return require('./value'); }`,
      "src/value.ts": "export const value = 1;",
    }, (context) => {
      const model = modelWithResolvedImports(context);
      expect(model.moduleEdges.toArray()).toEqual([
        expect.objectContaining({ consumer: `src/consumer.${extension}`, kind: "require", target: "src/value.ts" }),
      ]);
    });
  });

  it("keeps calls evaluating a with object outside its runtime-dependent body scope", () => {
    withArchitectureFixture({
      "src/consumer.js": "with (require('./value')) {}",
      "src/value.ts": "export const value = {};",
    }, (context) => {
      const model = createCodebaseModel(collectFactCatalog(context, [sourceTreeQuery]));
      expect(model.moduleEdges.toArray()).toEqual([
        expect.objectContaining({ consumer: "src/consumer.js", kind: "require", target: "src/value.ts" }),
      ]);
    });
  });
});
