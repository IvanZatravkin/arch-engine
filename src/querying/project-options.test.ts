import { describe, expect, it } from "@jest/globals";
import { ts } from "ts-morph";

import { SnapshotFileSystem, snapshotFromFiles } from "../snapshot";
import type { SourceModuleInput } from "./index";
import { loadQueryProject, openCapturedProject } from "./project";
import { queryProjectOptions } from "./project-options";

const snapshot = (files: Readonly<Record<string, string>>) => new SnapshotFileSystem(snapshotFromFiles(files));

describe("captured TypeScript project options", () => {
  it("preserves NodeNext module and moduleResolution in review mode while suppressing no-inputs", () => {
    const raw = snapshotFromFiles({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext", strict: false },
        include: [],
      }),
      "src/index.ts": "import type { MtsType } from \"./types.mjs\"; export const value: MtsType = { id: \"1\" };",
      "src/types.d.mts": "export interface MtsType { id: string; }",
    });
    const fs = new SnapshotFileSystem(raw);

    const opened = openCapturedProject(raw, { mode: "review", tsconfig: "tsconfig.json" });

    expect(opened.diagnostics).toEqual([]);
    expect(opened.options).toMatchObject({
      allowJs: true,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      noEmit: true,
      skipLibCheck: true,
      strict: false,
    });
    expect(opened.project.getSourceFiles().map((source) => fs.relative(source.getFilePath())))
      .toEqual(["src/index.ts"]);
    expect(
      opened.project.getSourceFileOrThrow(fs.absolute("src/index.ts"))
        .getImportDeclarations()[0]?.getModuleSpecifierSourceFile()?.getFilePath(),
    ).toBe(fs.absolute("src/types.d.mts"));
  });

  it("loads an options-only project and forces only noEmit, allowJs, and skipLibCheck over caller settings", () => {
    const files = snapshot({ "src/a.ts": "export const answer = 42;" });
    const options = queryProjectOptions(files, undefined, { target: ts.ScriptTarget.ES5, noEmit: false, allowJs: false }, true);
    const project = loadQueryProject(
      files,
      undefined,
      [{ filePath: "src/a.ts", kind: "production" }],
      { target: ts.ScriptTarget.ES5, noEmit: false, allowJs: false },
      true,
    );

    expect(options.diagnostics).toEqual([]);
    expect(options.compilerOptions).toMatchObject({
      allowJs: true,
      jsx: ts.JsxEmit.Preserve,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES5,
    });
    expect(project.getSourceFiles().map((source) => files.relative(source.getFilePath()))).toEqual(["src/a.ts"]);
  });

  it("resolves inherited options and jsconfig defaults from nested captured configs", () => {
    const files = snapshot({
      "packages/app/tsconfig.json": "{\n  // JSONC is accepted by TypeScript configs.\n  \"extends\": \"../base.json\",\n  \"compilerOptions\": { \"strict\": true, },\n}",
      "packages/base.json": JSON.stringify({ compilerOptions: { baseUrl: "./src", paths: { "@lib/*": ["lib/*"] } } }),
      "packages/src/lib/value.ts": "export const value = 1;",
      "packages/app/main.ts": "import { value } from \"@lib/value\"; void value;",
    });
    const options = queryProjectOptions(files, "packages/app/tsconfig.json");

    expect(options.diagnostics).toEqual([]);
    expect(options.compilerOptions.strict).toBe(true);
    expect(options.compilerOptions.paths).toEqual({ "@lib/*": ["lib/*"] });
    expect(options.compilerOptions.pathsBasePath).toBe(files.absolute("packages"));
    const project = loadQueryProject(files, "packages/app/tsconfig.json", [{ filePath: "packages/app/main.ts", kind: "production" }]);
    expect(project.getSourceFile(files.absolute("packages/app/main.ts"))?.getImportDeclarations()[0]?.getModuleSpecifierSourceFile()?.getFilePath())
      .toBe(files.absolute("packages/src/lib/value.ts"));

    const jsconfigSnap = snapshot({
      "jsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: "./src", paths: { "@app/*": ["app/*"] } } }),
      "src/app/mod.js": "export const ok = 1;",
      "src/main.js": "import { ok } from \"@app/mod\"; void ok;",
    });
    const jsOpened = openCapturedProject(jsconfigSnap, { mode: "review" });
    expect(jsOpened.diagnostics).toEqual([]);
    expect(jsOpened.project.getSourceFile(jsconfigSnap.absolute("src/main.js"))?.getImportDeclarations()[0]?.getModuleSpecifierSourceFile()?.getFilePath())
      .toBe(jsconfigSnap.absolute("src/app/mod.js"));
  });

  it("registers captured roots in deterministic path order before reads", () => {
    const files = snapshot({ "src/z.ts": "export {};", "src/a.ts": "export {};" });
    const modules: readonly SourceModuleInput[] = [
      { filePath: "src/z.ts", kind: "production" },
      { filePath: "src/a.ts", kind: "production" },
    ];
    const project = loadQueryProject(files, undefined, modules);

    expect(project.getSourceFiles().map((source) => files.relative(source.getFilePath()))).toEqual(["src/a.ts", "src/z.ts"]);
  });

  it("enforces excludePaths in both enumeration and the compiler host", () => {
    const files = snapshot({
      "src/a.ts": "import { hidden } from \"./private\"; export const value = hidden;",
      "src/private.ts": "export const hidden = 1;",
      "src/other.ts": "export const ok = 2;",
    });

    const opened = openCapturedProject(files, { excludePaths: ["src/private.ts"], mode: "review" });

    expect(opened.project.getSourceFiles().map((source) => files.relative(source.getFilePath()))).toEqual(["src/a.ts", "src/other.ts"]);
    expect(opened.project.getSourceFile(files.absolute("src/a.ts"))?.getImportDeclarations()[0]?.getModuleSpecifierSourceFile()).toBeUndefined();
  });

  it("rejects missing, empty, and out-of-snapshot config paths", () => {
    const files = snapshot({ "src/a.ts": "export {};" });

    expect(() => queryProjectOptions(files, "tsconfig.json")).toThrow("unavailable in snapshot");
    expect(() => queryProjectOptions(files, "")).toThrow("non-empty");
    expect(() => queryProjectOptions(files, "../tsconfig.json")).toThrow("escapes the snapshot root");
  });

  it("surfaces captured config diagnostics including TS5083 uncaptured extends while suppressing only no-inputs", () => {
    const missingRelative = snapshot({
      "tsconfig.json": JSON.stringify({ extends: "missing.json" }),
      "src/a.ts": "export {};",
    });
    let diagnostics: readonly string[] = [];

    loadQueryProject(missingRelative, "tsconfig.json", [{ filePath: "src/a.ts", kind: "production" }], undefined, false,
      (collected) => { diagnostics = collected; });

    expect(diagnostics).toContain("TS6053: File 'missing.json' not found.");

    const uncapturedExtends = snapshot({
      "tsconfig.json": JSON.stringify({ extends: "/outside/base.json", include: [] }),
      "src/a.ts": "export const broken: number = \"nope\";",
    });
    const opened = openCapturedProject(uncapturedExtends, { mode: "review", tsconfig: "tsconfig.json" });

    expect(opened.diagnostics).toEqual(["TS5083: Cannot read file '/outside/base.json'."]);
    expect(opened.project.getPreEmitDiagnostics().length).toBeGreaterThan(0);
  });

  it("throws in standard mode on syntactically malformed tsconfig.json while preserving review diagnostics", () => {
    const malformed = snapshot({
      "tsconfig.json": "{\n  \"compilerOptions\": {\n    \"strict\": true\n    \"module\": \"NodeNext\"\n  }\n}",
      "src/a.ts": "export const value = 1;",
    });

    expect(() => queryProjectOptions(malformed, "tsconfig.json")).toThrow(/Invalid TypeScript config/u);
    expect(() => loadQueryProject(malformed, "tsconfig.json", [{ filePath: "src/a.ts", kind: "production" }]))
      .toThrow(/Invalid TypeScript config/u);

    const opened = openCapturedProject(malformed, { mode: "review", tsconfig: "tsconfig.json" });
    expect(opened.diagnostics.length).toBeGreaterThan(0);
  });
});
