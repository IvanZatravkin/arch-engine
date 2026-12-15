import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Language, Parser } from "web-tree-sitter";

import { collectArchitectureFacts } from "../core";
import { createRepositoryFileQuery, sourceTreeQuery } from "../querying";
import { withArchitectureFixture } from "../testing";
import { rustParserWasmPath } from "../rust";

import { DEFAULT_MAX_FILE_LINES, fileLinesFindings } from "./file-lines";
import { hierarchyFindings, topLevelModule } from "./hierarchy";
import { runRustArchitecture } from "./rust";

afterEach(() => { jest.restoreAllMocks(); });

let parser: Parser;

beforeAll(async () => {
  await Parser.init();
  parser = new Parser();
  parser.setLanguage(await Language.load(fs.readFileSync(rustParserWasmPath())));
});

afterAll(() => parser.delete());

describe("fileLinesFindings legacy parity", () => {
  it("counts blank and comment lines, applies include/exclude globs, and flags only files above the limit", () => {
    const lines = (count: number): string => `${Array.from({ length: count }, (_, index) => index % 2 ? "" : `// ${index}`).join("\n")}\n`;
    const query = createRepositoryFileQuery({ id: "file-lines-parity", include: () => true });
    withArchitectureFixture({
      "src/at-limit.rs": lines(DEFAULT_MAX_FILE_LINES),
      "src/over-limit.rs": lines(DEFAULT_MAX_FILE_LINES + 1),
      "src/excluded.rs": lines(300),
      "migrations/large.sql": lines(400),
    }, ({ files }) => {
      const model = collectArchitectureFacts(files, {
        layers: [], moduleKind: () => "production", queries: [query], rules: [() => []], sourceGlobs: [], sourceRoots: [],
      });
      const findings = fileLinesFindings({ include: ["src/**/*.rs", "tests/**/*.rs"], exclude: ["src/excluded.rs"] }, query.key)(model);
      expect(findings.map(({ ruleId, source, what }) => ({ ruleId, file: source.filePath, what }))).toEqual([{
        ruleId: "file-size", file: "src/over-limit.rs",
        what: "src/over-limit.rs has 251 lines, above the 250-line limit (counting blank and comment lines).",
      }]);
    });
  });
});

describe("hierarchyFindings legacy parity", () => {
  it("reports runtime cross-branch access and private paths, including type-only private paths", () => {
    const sources = {
      "src/domain/left/runtime.ts": "import { value } from '../right/value'; export const result = value;",
      "src/domain/left/types.ts": "import type { Value } from '../right/value'; export type Result = Value;",
      "src/domain/left/public.ts": "import { value } from '../right'; export { value };",
      "src/domain/right/index.ts": "export { value } from './value';",
      "src/domain/right/value.ts": "export interface Value {} export const value = true;",
    };
    withArchitectureFixture(sources, ({ files }) => {
      const model = collectArchitectureFacts(files, {
        layers: [], moduleKind: () => "production", queries: [sourceTreeQuery], rules: [() => []],
        sourceGlobs: ["src/**/*.ts"], sourceRoots: ["src"], tsConfigFilePath: "tsconfig.json",
      });
      // Cross-branch runtime access is allowed only through a declared surface role; the index is that surface.
      const roleFor = (filePath: string): string => (filePath.endsWith("/index.ts") ? "surface" : "implementation");
      const findings = hierarchyFindings({
        allowedRuntimeDependencies: [{ source: "implementation", targets: ["surface"] }], roleFor, sourceRoots: ["src/domain"],
      })(model);
      expect(findings.map(({ ruleId, source }) => [ruleId, source.filePath])).toEqual([
        ["hierarchy-cross-branch-access", "src/domain/left/runtime.ts"],
        ["hierarchy-child-index-boundary", "src/domain/left/runtime.ts"],
        ["hierarchy-child-index-boundary", "src/domain/left/types.ts"],
      ]);
    });
    expect(topLevelModule("src", "src/lib.rs")).toBeUndefined();
    expect(topLevelModule("src", "src/handlers/reply.rs")).toBe("handlers");
    expect(topLevelModule("src", "tests/integration.rs")).toBeUndefined();
  });
});

describe("runRustArchitecture legacy parity", () => {
  const fixture = async (
    files: Readonly<Record<string, string>>,
    extra: Partial<Parameters<typeof runRustArchitecture>[0]> = {},
    links: Readonly<Record<string, string>> = {},
  ) => {
    const rootDirectory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rust-rules-parity-")));
    try {
      for (const [file, text] of Object.entries(files)) {
        const absolute = path.join(rootDirectory, file);
        fs.mkdirSync(path.dirname(absolute), { recursive: true });
        fs.writeFileSync(absolute, text);
      }
      for (const [linkPath, target] of Object.entries(links)) {
        const absolute = path.join(rootDirectory, linkPath);
        fs.mkdirSync(path.dirname(absolute), { recursive: true });
        fs.symlinkSync(target, absolute);
      }
      return await runRustArchitecture({
        rootDirectory, layers: {}, layerGuidance: { why: "Modules have owners.", how: "Update the layer policy." }, parser, ...extra,
      });
    } finally {
      fs.rmSync(rootDirectory, { recursive: true, force: true });
    }
  };

  it("reports the seeded inline-test, module-cycle, hierarchy, SQL, and file-size findings", async () => {
    const output = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const longFile = `${"// line\n".repeat(DEFAULT_MAX_FILE_LINES + 1)}`;
    const status = await fixture({
      "src/lib.rs": "mod alpha; mod beta; mod long; #[cfg(test)] mod tests {}\nconst QUERY: &str = \"SELECT * FROM users\";\n",
      "src/alpha.rs": "use crate::beta::Beta; pub struct Alpha(pub Beta);\n",
      "src/beta.rs": "use crate::alpha::Alpha; pub struct Beta(pub Alpha);\n",
      "src/long.rs": longFile,
    }, { sql: { homePattern: "^src/db/sql\\.rs$", ruleId: "sql-outside-store", guidance: { why: "SQL has one owner.", how: "Move it to the SQL module." } } });
    expect(status).toBe(1);
    const findings = output.mock.calls.flat().join("\n");
    expect(findings).toContain("inline-test-module");
    expect(findings).toContain("module-cycle");
    expect(findings).toContain("hierarchy-cross-branch-access");
    expect(findings).toContain("sql-outside-store");
    expect(findings).toContain("file-size");
  });

  it("returns zero for a clean crate", async () => {
    jest.spyOn(console, "log").mockImplementation(() => undefined);
    await expect(fixture({ "src/lib.rs": "" }, { layers: { domain: [] } })).resolves.toBe(0);
  });

  it("does not report clean when an in-scope Rust file exceeds snapshot capture limits", async () => {
    const output = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const omitted = "//" + "x".repeat(8 * 1024 * 1024);
    const status = await fixture({ "src/lib.rs": "", "src/large.rs": omitted });
    expect(status).toBe(1);
    expect(output.mock.calls.flat().join("\n")).toContain("rust-file-not-captured");
  });

  it("returns exit 1 when an in-scope Rust file is an omitted disallowed symlink", async () => {
    const output = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const status = await fixture(
      { "src/lib.rs": "", "node_modules/pkg/bad.rs": "pub fn bad() {}\n" },
      {},
      { "src/bad.rs": "../node_modules/pkg/bad.rs" },
    );
    expect(status).toBe(1);
    const text = output.mock.calls.flat().join("\n");
    expect(text).toContain("rust-file-not-captured");
    expect(text).toContain("src/bad.rs");
  });

  it("returns exit 1 when an in-scope test Rust file is an unfollowed symlink", async () => {
    const output = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const status = await fixture(
      { "src/lib.rs": "" },
      {},
      { "tests/link.rs": "/nonexistent/outside.rs" },
    );
    expect(status).toBe(1);
    const text = output.mock.calls.flat().join("\n");
    expect(text).toContain("rust-file-not-captured");
    expect(text).toContain("tests/link.rs");
  });
});
