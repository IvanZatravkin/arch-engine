/** Purpose: Compose the shared Rust architecture checks with caller-owned layer and SQL policy. */
import path from "node:path";
import type { Parser as RustParser } from "web-tree-sitter";

import { finding, runArchitecture, type ArchitectureRule } from "../core";
import { createRepositoryFileQuery, isRepositoryFilePath, type CodebaseModel } from "../querying";
import { formatFindings } from "../reporting";
import { createRustSourceTreeQuery, createRustSyntaxQuery, rustParserWasmPath, rustSyntaxFactsKey, type RustSyntaxFact } from "../rust";

interface RustArchitectureOptions {
  /** Absolute or caller-relative path to the crate root. */
  readonly rootDirectory: string;
  /** An initialized parser; callers that supply it retain ownership. */
  readonly parser?: RustParser;
  /** Runtime `use` dependencies by Rust top-level module. */
  readonly layers: Readonly<Record<string, readonly string[]>>;
  readonly sql?: {
    readonly homePattern: string;
    readonly ruleId: "sql-outside-store" | "sql-outside-repository";
    readonly guidance: { readonly why: string; readonly how: string };
  };
  readonly rolePrefixes?: readonly { readonly prefix: string; readonly role: string }[];
  readonly layerGuidance: { readonly why: string; readonly how: string };
  readonly maxLines?: number;
}

const sqlKeyword = /\b(?:SELECT|INSERT|UPDATE|DELETE|FROM|WHERE|JOIN|VALUES|RETURNING|CREATE|ALTER|DROP|TRUNCATE)\b/u;
const sqlStatement = /\b(?:select\s[\s\S]*\sfrom|insert\s+into|update\s+\S+\s+set|delete\s+from)\b/iu;
const inScopeRustPath = /^(?:src|tests)\/.*\.rs$/u;

/**
 * Run common Rust checks and print findings using the standard formatter. The parser runtime remains optional until called.
 * Returns 0 when clean and 1 when policy findings are printed; analysis failures throw.
 */
export const runRustArchitecture = async (options: RustArchitectureOptions): Promise<number> => {
  const rootDirectory = path.resolve(options.rootDirectory);
  const { Language, Parser } = await import("web-tree-sitter");
  let parser = options.parser;
  let ownedParser: RustParser | undefined;
  try {
    if (parser === undefined) {
      await Parser.init();
      parser = new Parser();
      ownedParser = parser;
      parser.setLanguage(await Language.load(rustParserWasmPath()));
    }
    const activeParser = parser;
    const roleFor = (filePath: string): string | undefined =>
      options.rolePrefixes?.find(({ prefix }) => filePath.startsWith(prefix))?.role ?? topLevelModule("src", filePath);
    const rustFileMetricsQuery = createRepositoryFileQuery({
      excludeDirectory: (directory) => directory === "target" || !isRepositoryFilePath(directory),
      id: "rust-file-metrics",
      include: (filePath) => inScopeRustPath.test(filePath),
    });
    const rules: ArchitectureRule[] = [
      ...(options.sql === undefined ? [] : [sqlFindings(new RegExp(options.sql.homePattern, "u"), options.sql.ruleId, options.sql.guidance)]),
      rustCaptureLimitFindings,
      inlineTestFindings,
      hierarchyFindings({
        allowedRuntimeDependencies: Object.entries(options.layers).filter(([, targets]) => targets.length > 0)
          .map(([source, targets]) => ({ source, targets })),
        branches: "top-level-module",
        crossBranchGuidance: options.layerGuidance,
        roleFor,
        sourceRoots: ["src"],
      }),
      moduleCycleFindings,
      fileLinesFindings({ include: ["src/**/*.rs", "tests/**/*.rs"], maxLines: options.maxLines ?? 250 }, rustFileMetricsQuery.key),
    ];
    const findings = runArchitecture(rootDirectory, {
      layers: [{ name: "source", path: "src" }],
      moduleKind: (filePath) => filePath.startsWith("tests/") || /^src\/(?:.*\/)?tests\.rs$/u.test(filePath) ? "test" : "production",
      queries: [createRustSourceTreeQuery(activeParser), createRustSyntaxQuery(activeParser), rustFileMetricsQuery],
      rules,
      sourceGlobs: ["src/**/*.rs", "tests/**/*.rs"],
      sourceRoots: ["."],
    });
    if (findings.length > 0) {
      console.error(formatFindings(findings));
      return 1;
    }
    console.log("Architecture rules: no findings.");
    return 0;
  } finally {
    ownedParser?.delete();
  }
};

const rustCaptureLimitFindings: ArchitectureRule = (model) => model.provenance.limits
  .filter(({ kind, path: filePath }) => kind !== "directory" && inScopeRustPath.test(filePath))
  .map(({ path: filePath, reason }) => finding(
    "rust-file-not-captured", filePath,
    `${filePath} was not analyzed because snapshot capture omitted it (${reason}).`,
    "Architecture checks cannot report a clean result when an in-scope Rust file is missing from the snapshot.",
    "Ensure all in-scope Rust files are regular in-root files within the capture budget.",
  ));

const inlineTestFindings: ArchitectureRule = (model: CodebaseModel) => model.facts.read(rustSyntaxFactsKey)
  .filter((fact): fact is Extract<RustSyntaxFact, { kind: "test-module" }> => fact.kind === "test-module" && fact.inline)
  .map(({ filePath, line, column }) => finding(
    "inline-test-module", filePath, `${filePath} declares an inline #[cfg(test)] module.`,
    "Inline test modules grow production files and mix test setup into the code under review.",
    "Move the tests to tests/ (or a `mod tests;` file) and test through the public API.", line, column,
  ));

const moduleCycleFindings: ArchitectureRule = (model) => model.graph.stronglyConnectedComponents(model.moduleEdges.toArray()).map(({ modules, witness }) =>
  finding(
    "module-cycle", witness[0].consumer,
    `Modules ${modules.join(", ")} depend on each other in a cycle (${witness.map(({ consumer, target }) => `${consumer} -> ${target}`).join("; ")}).`,
    "A cycle makes the modules one unit: none can be understood, tested or moved without the others.",
    "Move the shared item into the module both depend on, or pass it in from the parent that wires them.",
    witness[0].line, witness[0].column,
  ));

const sqlFindings = (
  sqlHome: RegExp,
  ruleId: "sql-outside-store" | "sql-outside-repository",
  guidance: { readonly why: string; readonly how: string },
): ArchitectureRule => (model) => model.facts.read(rustSyntaxFactsKey)
  .filter((fact): fact is Extract<RustSyntaxFact, { kind: "string-literal" }> =>
    fact.kind === "string-literal" && !sqlHome.test(fact.filePath) && (sqlKeyword.test(fact.text) || sqlStatement.test(fact.text)))
  .map(({ filePath, line, column, text }) => finding(
    ruleId, filePath, `${filePath} holds SQL text outside its declared SQL home: "${text.slice(0, 60)}".`,
    guidance.why, guidance.how, line, column,
  ));

export type { RustArchitectureOptions };
import { fileLinesFindings } from "./file-lines";
import { hierarchyFindings, topLevelModule } from "./hierarchy";
