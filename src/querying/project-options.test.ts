/** Purpose: Verify captured config parsing, host scoping and provider selection in the native session. */
import { describe, expect, it } from "@jest/globals";
import { JsxEmit, ModuleKind, ModuleResolutionKind, ScriptTarget } from "typescript7/sync";

import { typescript, withTypeScriptScope } from "../engine/typescript";
import type { TypeScriptProviderOptions } from "../engine/typescript-options";
import { SnapshotFileSystem, snapshotFromFiles } from "../snapshot";
import { defineFactKey, requireQuerySession, type QueryContext, type SourceModuleInput } from "./index";
import { withTs7Host, type Ts7Host } from "./ts7-host";
import { hostForSession } from "./ts7-session";

const snapshot = (files: Readonly<Record<string, string>>) => new SnapshotFileSystem(snapshotFromFiles(files));

const inspectProject = (
  files: SnapshotFileSystem, options: TypeScriptProviderOptions, inspect: (host: Ts7Host, context: QueryContext) => void,
) => {
  const key = defineFactKey<boolean>("inspect-project");
  const { catalog, output } = typescript({ ...options, extensions: [{
    key,
    collect(context) {
      inspect(hostForSession(requireQuerySession(context)), context);
      return [true];
    },
  }] }).collect(files);
  expect(catalog.read(key)).toEqual([true]);
  return output;
};

const targets = (host: Ts7Host, file: string) => host.sources.get(file)!.imports.map(host.resolutionOf);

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
    inspectProject(new SnapshotFileSystem(raw), { mode: "review", tsconfig: "tsconfig.json" }, (host, context) => {
      expect(host.diagnostics).toEqual([]);
      expect(host.options).toMatchObject({
        allowJs: true, module: ModuleKind.NodeNext, moduleResolution: ModuleResolutionKind.NodeNext,
        noEmit: true, skipLibCheck: true, strict: false,
      });
      expect(context.sourceModules.map(({ filePath }) => filePath)).toEqual(["src/index.ts"]);
      expect(targets(host, "src/index.ts")).toEqual([{ state: "internal", file: "src/types.d.mts" }]);
      expect(host.sources.has("src/types.d.mts")).toBe(true);
    });
  });

  it("loads an options-only project and forces only noEmit, allowJs, and skipLibCheck over caller settings", () => {
    const files = snapshot({ "src/a.ts": "export const answer = 42;" });
    withTs7Host({
      files, sourceModules: [{ filePath: "src/a.ts", kind: "production" }],
      supportPaths: [], declarationPaths: [], review: true,
      compilerOptions: { target: ScriptTarget.ES2017, noEmit: false, allowJs: false, skipLibCheck: false, strict: false },
    }, (host) => {
      expect(host.diagnostics).toEqual([]);
      expect(host.options).toMatchObject({
        allowJs: true, jsx: JsxEmit.Preserve, module: ModuleKind.ESNext, moduleResolution: ModuleResolutionKind.Bundler,
        noEmit: true, skipLibCheck: true, target: ScriptTarget.ES2017, strict: false,
      });
      expect([...host.sources.keys()]).toEqual(["src/a.ts"]);
    });
  });

  it("reports the removed ES5 target in review and refuses it for report proofs", () => {
    const files = snapshot({
      "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES5" } }),
      "src/a.ts": "export const answer = 42;",
    });
    const error = "TS5108: Option 'target=ES5' has been removed. Please remove it from your configuration.";
    const detail = `Invalid TypeScript config (tsconfig.json): ${error}`;
    const { limits } = inspectProject(files, { mode: "review" }, (host) => {
      expect(host.diagnostics).toEqual([error]);
      expect(host.configuredFiles).toEqual([]);
    });
    expect(limits).toContainEqual({ detail, kind: "parse-error", location: { file: "tsconfig.json" }, provider: "typescript" });
    expect(() => typescript({ tsconfig: "tsconfig.json" }).collect(files)).toThrow(detail);
    expect(() => withTypeScriptScope(files, {}, ({ query }) => query())).toThrow(detail);
  });

  it("accepts the ES2015 target for review and report proofs", () => {
    const files = snapshot({
      "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2015" } }),
      "src/a.ts": "export const answer = 42;",
    });
    const { limits } = inspectProject(files, { mode: "review" }, (host) => {
      expect(host.options.target).toBe(ScriptTarget.ES2015);
      expect(host.diagnostics).toEqual([]);
      expect(host.configuredFiles).toEqual(["src/a.ts"]);
    });
    expect(limits).toEqual([]);
    withTypeScriptScope(files, {}, ({ query }) => {
      expect(query().configuredFiles).toEqual(["src/a.ts"]);
    });
  });

  it("resolves inherited options and jsconfig defaults from nested captured configs", () => {
    const files = snapshot({
      "packages/app/tsconfig.json": "{\n  // JSONC is accepted by TypeScript configs.\n  \"extends\": \"../base.json\",\n  \"compilerOptions\": { \"strict\": true, },\n}",
      "packages/base.json": JSON.stringify({ compilerOptions: { baseUrl: "./src", paths: { "@lib/*": ["lib/*"] } } }),
      "packages/src/lib/value.ts": "export const value = 1;",
      "packages/app/main.ts": "import { value } from \"@lib/value\"; void value;",
    });
    inspectProject(files, { tsconfig: "packages/app/tsconfig.json", globs: ["packages/app/**/*.ts"] }, (host) => {
      expect(host.diagnostics).toEqual([]);
      expect(host.options.strict).toBe(true);
      expect(host.baseUrlCompatibility).toBe("typescript-5.9");
      expect(host.options.paths).toEqual({
        "@lib/*": [files.absolute("packages/src/lib/*")], "*": [files.absolute("packages/src/*")],
      });
      expect(targets(host, "packages/app/main.ts")).toEqual([{ state: "internal", file: "packages/src/lib/value.ts" }]);
    });

    const jsconfigSnap = snapshot({
      "jsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: "./src", paths: { "@app/*": ["app/*"] } } }),
      "src/app/mod.js": "export const ok = 1;",
      "src/main.js": "import { ok } from \"@app/mod\"; void ok;",
    });
    inspectProject(jsconfigSnap, { mode: "review" }, (host) => {
      expect(host.diagnostics).toEqual([]);
      expect(host.options.configFilePath).toBe(jsconfigSnap.absolute("jsconfig.json"));
      expect(targets(host, "src/main.js")).toEqual([{ state: "internal", file: "src/app/mod.js" }]);
    });
  });

  it("registers captured roots in deterministic path order before reads", () => {
    const files = snapshot({ "src/z.ts": "export {};", "src/a.ts": "export {};" });
    const modules: readonly SourceModuleInput[] = [
      { filePath: "src/z.ts", kind: "production" },
      { filePath: "src/a.ts", kind: "production" },
    ];
    withTs7Host({ files, sourceModules: modules, review: false, supportPaths: [], declarationPaths: [] }, (host) => {
      expect([...host.sources.keys()]).toEqual(["src/a.ts", "src/z.ts"]);
    });
  });

  it("enforces excludePaths in both enumeration and the compiler host", () => {
    const files = snapshot({
      "src/a.ts": "import { hidden } from \"./private\"; export const value = hidden;",
      "src/private.ts": "export const hidden = 1;",
      "src/other.ts": "export const ok = 2;",
    });

    inspectProject(files, { excludePaths: ["src/private.ts"], mode: "review" }, (host, context) => {
      expect(context.sourceModules.map(({ filePath }) => filePath)).toEqual(["src/a.ts", "src/other.ts"]);
      expect([...host.sources.keys()].sort()).toEqual(["src/a.ts", "src/other.ts"]);
      expect(targets(host, "src/a.ts")).toEqual([expect.objectContaining({ state: "local-missing" })]);
    });
  });

  it("rejects missing, empty, and out-of-snapshot config paths", () => {
    const files = snapshot({ "src/a.ts": "export {};" });

    expect(() => typescript({ tsconfig: "tsconfig.json" }).collect(files)).toThrow("unavailable in snapshot");
    expect(() => typescript({ tsconfig: "" }).collect(files)).toThrow("non-empty");
    expect(() => typescript({ tsconfig: "../tsconfig.json" }).collect(files)).toThrow("escapes the snapshot root");
  });

  it("surfaces captured config diagnostics including TS5083 uncaptured extends while suppressing only no-inputs", () => {
    const missingRelative = snapshot({
      "tsconfig.json": JSON.stringify({ extends: "missing.json" }),
      "src/a.ts": "export {};",
    });
    inspectProject(missingRelative, { tsconfig: "tsconfig.json" }, (host) => {
      expect(host.diagnostics).toContain("TS6053: File 'missing.json' not found.");
    });

    const uncapturedExtends = snapshot({
      "tsconfig.json": JSON.stringify({ extends: "/outside/base.json", include: [] }),
      "src/a.ts": "export const broken: number = \"nope\";",
    });
    inspectProject(uncapturedExtends, { mode: "review", tsconfig: "tsconfig.json" }, (host, context) => {
      expect(host.diagnostics).toEqual(["TS5083: Cannot read file '/outside/base.json'."]);
      const session = requireQuerySession(context);
      const [errors] = session.diagnostics([session.sourceFor("src/a.ts")!]);
      expect(errors?.some(({ code }) => code === 2322)).toBe(true);
    });
  });

  it("throws in standard mode on syntactically malformed tsconfig.json while preserving review diagnostics", () => {
    const malformed = snapshot({
      "tsconfig.json": "{\n  \"compilerOptions\": {\n    \"strict\": true\n    \"module\": \"NodeNext\"\n  }\n}",
      "src/a.ts": "export const value = 1;",
    });

    expect(() => typescript({ tsconfig: "tsconfig.json" }).collect(malformed)).toThrow(/Invalid TypeScript config/u);
    expect(() => withTypeScriptScope(malformed, {}, ({ query }) => query())).toThrow(/Invalid TypeScript config/u);
    inspectProject(malformed, { mode: "review", tsconfig: "tsconfig.json" }, (host) => {
      expect(host.configError).toMatch(/^TS\d+:/u);
      expect(host.diagnostics).toContain(host.configError);
    });
  });
});
