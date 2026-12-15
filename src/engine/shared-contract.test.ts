import { describe, expect, it } from "@jest/globals";

import type { FactCatalog } from "../querying";
import { createSnapshot, snapshotFromFiles } from "../snapshot";

import { openEngine, typescript as typescriptProvider, unavailable, type EngineProvider } from "./index";

const fixture = (provider: EngineProvider, files: Record<string, string>) => {
  const snapshot = snapshotFromFiles(files);
  return openEngine(snapshot, { cache: false, providers: [provider] });
};

const catalogFor = (files: Parameters<EngineProvider["collect"]>[0]): FactCatalog => ({
  has: () => false, provenance: files.provenance, read: () => [],
});

describe("shared query contract", () => {
  it("keeps canonical WGSL coverage distinct from a clean syntax query and from IR", () => {
    const provider: EngineProvider = {
      name: "wgsl",
      sources: () => ["shaders/clean.wgsl"],
      collect(files) {
        const catalog: FactCatalog = { has: () => false, provenance: files.provenance, read: () => [] };
        const module = {
          certainty: "syntax" as const, id: "wgsl:module:clean", kind: "module" as const,
          location: { column: 1, file: "shaders/clean.wgsl", line: 1 }, provider: "wgsl", subkind: "production",
        };
        const declaration = {
          certainty: "syntax" as const, id: "wgsl:function:clean", kind: "declaration" as const,
          location: { column: 1, file: "shaders/clean.wgsl", line: 1 }, name: "clean", provider: "wgsl", subkind: "function",
          attrs: { canonicalKind: "naga-ir", canonicalVersion: "30.0.2" },
        };
        const call = {
          certainty: "syntax" as const, id: "wgsl:site:call:clean", kind: "site" as const,
          location: { column: 1, file: "shaders/clean.wgsl", line: 1 }, name: "clean", provider: "wgsl", subkind: "call",
        };
        return {
          catalog,
          output: {
            collected: new Set(["module", "declaration", "site:call", "relation:calls", "relation:constructs", "relation:references",
              "relation:type-references", "heritage", "wgsl:canonical:ir:30.0.2"]), entities: [module, declaration, call], limits: [], provider: "wgsl",
            relations: [
              { certainty: "syntax" as const, from: module.id, kind: "contains" as const, location: declaration.location,
                provider: "wgsl", resolved: true, to: declaration.id },
              { certainty: "syntax" as const, from: declaration.id, kind: "contains" as const, location: call.location,
                provider: "wgsl", resolved: true, to: call.id },
              { certainty: "syntax" as const, from: call.id, kind: "calls" as const, location: call.location,
                provider: "wgsl", resolved: true, site: call.id, to: declaration.id },
            ], universe: ["shaders/clean.wgsl"],
          },
        };
      },
    };
    const engine = fixture(provider, { "shaders/clean.wgsl": "fn clean() {}" });
    const control = engine.query().files("shaders/clean.wgsl").declarations({ kind: "function" });
    expect(control.expect(1).ok).toBe(true);
    expect(engine.query().files("shaders/clean.wgsl").sites({ kind: "call" }).targets().all().items.map(({ id }) => id))
      .toEqual(["wgsl:function:clean"]);
    expect(engine.query().files("shaders/clean.wgsl").declarations({ name: "clean" }).sources().all().items.map(({ id }) => id))
      .toEqual(["wgsl:site:call:clean"]);

    const syntax = control.where({ attrs: { canonicalForm: "syntax-v1" } });
    const syntaxJson = engine.fromJSON(syntax.toJSON());
    expect([syntax.expect(0).ok, syntaxJson.expect(0).ok, syntax.expect(0).limits[0]?.detail]).toEqual([
      false, false, expect.stringContaining("wgsl:canonical"),
    ]);
    expect(engine.query().files("shaders/clean.wgsl").declarations({ name: "missing" })
      .where({ attrs: { canonicalForm: "syntax-v1" } }).expect(0).ok).toBe(false);

    const ir = control.where({ attrs: { canonicalKind: "naga-ir", canonicalVersion: "30.0.2" } });
    expect(ir.expect(1).ok).toBe(true);
    const wrongIrVersion = control.where({ attrs: { canonicalKind: "naga-ir", canonicalVersion: "29.0.0" } });
    expect([wrongIrVersion.expect(0).ok, wrongIrVersion.expect(0).limits[0]?.detail])
      .toEqual([false, expect.stringContaining("wgsl:canonical:ir:29.0.0")]);
  });

  it("selects packages and traverses only the requested consumer relationship", () => {
    const provider: EngineProvider = {
      name: "typescript",
      sources: () => ["packages/demo/index.ts"],
      collect(files) {
        const catalog: FactCatalog = { has: () => false, provenance: files.provenance, read: () => [] };
        const entity = (id: string, kind: "package" | "site" | "module" | "declaration" | "extension", subkind: string, file: string, name?: string) => ({
          certainty: "syntax" as const, id, kind, location: { column: 1, file, line: 1 }, ...(name === undefined ? {} : { name }),
          provider: "typescript", subkind,
        });
        const pkg = entity("pkg", "package", "npm-package", "packages/demo/package.json", "demo");
        const entry = entity("entry", "site", "package-entry", "packages/demo/package.json", "index");
        const module = entity("module", "module", "production", "packages/demo/index.ts");
        const declaration = entity("declaration", "declaration", "function", "packages/demo/index.ts", "default");
        const style = entity("style", "extension", "style-definition", "packages/demo/style.ts", "theme");
        const property = entity("property", "site", "style-property", "packages/demo/style.ts", "color");
        const entities = [pkg, entry, module, declaration, style, property];
        const relation = (from: string, to: ReturnType<typeof entity>, kind: "contains" | "entry-module" | "exposes" | "style-origin", exportedAs?: string) => ({
          certainty: "syntax" as const, from, kind, location: to.location,
          provider: "typescript", resolved: true, to: to.id,
          ...(exportedAs === undefined ? {} : { attrs: { exportedAs } }),
        });
        return {
          catalog,
          output: {
            collected: new Set(["module", "declaration", "package:npm-package", "site:package-entry", "site:style-property",
              "extension:style-definition", "relation:entry-module", "relation:exposes", "relation:style-origin"]),
            entities, limits: [], provider: "typescript",
            relations: [relation(pkg.id, entry, "contains"), relation(module.id, declaration, "contains"), relation(style.id, property, "contains"),
              relation(entry.id, module, "entry-module"), relation(entry.id, declaration, "exposes", "default"),
              relation(entry.id, declaration, "exposes", "primary"), relation(property.id, declaration, "style-origin")],
            universe: ["packages/demo/index.ts"],
          },
        };
      },
    };
    const engine = fixture(provider, { "packages/demo/index.ts": "export function main() {}" });
    const packageTargets = engine.query().packages({ kind: "npm-package", name: "demo", glob: "packages/*/package.json" })
      .sites({ kind: "package-entry" }).targets({ kind: "entry-module" });
    const fromJson = engine.fromJSON(packageTargets.toJSON());
    expect(packageTargets.one().id).toBe("module");
    expect(fromJson.one().id).toBe("module");
    expect(packageTargets.inspect().touched.relations.map(({ kind }) => kind)).toEqual(["entry-module"]);
    expect(engine.query().files("packages/demo/index.ts").declarations({ name: "default" }).sources({ kind: "exposes" }).one().id).toBe("entry");
    const aliases = engine.query().packages({ name: "demo" }).sites({ kind: "package-entry" }).targets({ kind: "exposes" }).inspect();
    expect(aliases.touched.relations.filter(({ kind }) => kind === "exposes").map(({ attrs }) => attrs?.exportedAs).sort())
      .toEqual(["default", "primary"]);
    expect(engine.query().extensions({ kind: "style-definition" }).sites({ kind: "style-property" })
      .targets({ kind: "style-origin" }).one().id).toBe("declaration");
  });

  it("keeps omitted source and directory coverage scoped, and parse errors block only their provider and file", () => {
    const snapshot = createSnapshot({
      files: { "src/broken.py": "class Broken(:", "src/clean.py": "class Clean: pass", "src/ok.ts": "export const ok = 1;" },
      label: "coverage", source: "memory",
      uncaptured: [{ kind: "directory", path: "vendor_hidden", reason: "not-selected" }],
    });
    const python: EngineProvider = {
      name: "python", sources: () => ["src/broken.py", "src/clean.py"],
      collect(files) {
        const module = {
          certainty: "syntax" as const, id: "python:module:clean", kind: "module" as const,
          location: { column: 1, file: "src/clean.py", line: 1 }, provider: "python", subkind: "production",
        };
        return { catalog: catalogFor(files), output: {
          collected: new Set(["module", "declaration"]), entities: [module], provider: "python", relations: [],
          limits: [{ kind: "parse-error" as const, provider: "python", location: { file: "src/broken.py" }, detail: "broken input" }],
          universe: ["src/broken.py", "src/clean.py"],
        } };
      },
    };
    const typescript: EngineProvider = {
      name: "typescript", sourceGlobs: ["src/**/*.ts"], sources: () => ["src/ok.ts"],
      collect(files) {
        const module = {
          certainty: "syntax" as const, id: "typescript:module:ok", kind: "module" as const,
          location: { column: 1, file: "src/ok.ts", line: 1 }, provider: "typescript", subkind: "production",
        };
        const declaration = {
          certainty: "syntax" as const, id: "typescript:declaration:ok", kind: "declaration" as const,
          location: module.location, name: "ok", provider: "typescript", subkind: "variable",
        };
        return { catalog: catalogFor(files), output: {
          collected: new Set(["module", "declaration"]), entities: [module, declaration], provider: "typescript", relations: [],
          limits: [], universe: ["src/ok.ts"],
        } };
      },
    };
    const engine = openEngine(snapshot, { cache: false, providers: [python, typescript] });
    expect(engine.query().files("src/broken.py").declarations().expect(0).ok).toBe(false);
    expect(() => engine.query().files("src/broken.py").declarations().one()).toThrow(/broken input/u);
    expect(engine.query().files("src/clean.py").declarations().expect(0).ok).toBe(true);
    expect(engine.query().declarations({ name: "ok" }).provider("typescript").expect(1).ok).toBe(true);
    expect(engine.query().files("vendor_hidden/**/*.py").declarations().expect(0).ok).toBe(false);
    expect(engine.query().files("vendor_hidden/*.py").declarations().expect(0).ok).toBe(false);
    expect(engine.query().files("src/clean.py").declarations().expect(0).ok).toBe(true);
    const missingPython = openEngine(snapshot, { cache: false, providers: [typescript, unavailable("python", "parser missing")] });
    expect(missingPython.query().files("vendor_hidden/**/*.py").declarations().expect(0).ok).toBe(false);
    expect(missingPython.query().declarations({ name: "ok" }).provider("typescript").expect(1).ok).toBe(true);
    const excludedPython: EngineProvider = {
      name: "python", sourceGlobs: ["**/*.py"], excludedDirectories: ["vendor_hidden"], sources: () => [],
      collect() { throw new Error("parser missing"); },
    };
    expect(openEngine(snapshot, { cache: false, providers: [excludedPython] })
      .query().files("vendor_hidden/**/*.py").declarations().expect(0).ok).toBe(true);
  });

  it("keeps exact omitted-file queries unknown across source providers while clean files remain queryable", () => {
    const cases = [
      { extension: "ts", name: "typescript" }, { extension: "rs", name: "rust" },
      { extension: "py", name: "python" }, { extension: "go", name: "go" },
      { extension: "wgsl", name: "wgsl" }, { extension: "yaml", name: "yaml" },
    ] as const;
    const files = Object.fromEntries(cases.map(({ extension }) => [`src/clean.${extension}`, "clean"]));
    const snapshot = createSnapshot({
      files, label: "omitted-directory", source: "memory",
      uncaptured: [{ kind: "directory", path: "vendor_hidden", reason: "not-selected" }],
    });
    const providers: EngineProvider[] = cases.map(({ extension, name }) => {
      const file = `src/clean.${extension}`;
      return {
        name, sourceGlobs: [`**/*.${extension}`], sources: () => [file],
        collect(input) {
          const module = {
            certainty: "syntax" as const, id: `${name}:module:${file}`, kind: "module" as const,
            location: { column: 1, file, line: 1 }, provider: name, subkind: "production",
          };
          const declaration = {
            certainty: "syntax" as const, id: `${name}:declaration:${file}`, kind: "declaration" as const,
            location: module.location, name: "clean", provider: name, subkind: "function",
          };
          return {
            catalog: catalogFor(input),
            output: {
              collected: new Set(["module", "declaration", "relation:contains"]), entities: [module, declaration], limits: [], provider: name,
              relations: [{ certainty: "syntax", from: module.id, kind: "contains", location: declaration.location,
                provider: name, resolved: true, to: declaration.id }], universe: [file],
            },
          };
        },
      };
    });
    const engine = openEngine(snapshot, { cache: false, providers });

    for (const { extension } of cases) {
      const omitted = engine.query().files(`vendor_hidden/hidden.${extension}`).declarations().expect(0);
      expect([omitted.count, omitted.ok]).toEqual([0, false]);
      const clean = engine.query().files(`src/clean.${extension}`).declarations({ name: "clean" }).expect(1);
      expect([clean.count, clean.ok]).toEqual([1, true]);
    }
  });

  it("isolates malformed package metadata from ordinary TypeScript collection", () => {
    const snapshot = snapshotFromFiles({
      "package.json": "{broken",
      "tsconfig.json": JSON.stringify({ compilerOptions: { noLib: true } }),
      "src/index.ts": "export const visible = 1;",
    });
    const engine = openEngine(snapshot, { cache: false, providers: [typescriptProvider({ tsconfig: "tsconfig.json" })] });
    expect(engine.query().files("src/index.ts").declarations({ name: "visible" }).expect(1).ok).toBe(true);
  });
});
