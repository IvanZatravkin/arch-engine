import { collectArchitectureFacts, type ArchitectureConfig } from "arch-engine/core";
import type { FactKey as ImportFactKey } from "arch-engine/querying";
import type { FactKey as RequireFactKey } from "arch-engine/querying" with { "resolution-mode": "require" };
import {
  GO_TREE_SITTER_TABLE, LANGUAGE_REGISTRY, PYTHON_TREE_SITTER_TABLE, RUBY_TREE_SITTER_TABLE,
  TREE_SITTER_TABLES, allSourceExtensions, createTreeSitterProvider, getLanguage, getTreeSitterTable,
  grammarWasmPath, knownLanguageIds, languageForPath, loadTreeSitterLanguage, openEngine,
  treeSitterFactsKey, treeSitterLanguageEntries, typescript, unavailable, yaml,
  type DependenciesArg, type Entity, type Explanation, type GrammarAssetMetadata, type LanguageCollectorKind,
  type LanguageEntry, type RustProviderOptions, type SiteKind, type TreeSitterFact, type TreeSitterFileFacts,
  type TreeSitterLanguageRuntime, type TreeSitterLoadOptions, type TreeSitterProviderOptions, type TreeSitterTableRow,
} from "arch-engine/engine";
import { wgsl, type WgslParser } from "arch-engine/wgsl";
import type { RustArchitectureOptions, RustParser } from "arch-engine/rust";
import {
  canonicalPath, createPackageSurfaceQuery, declaredPackageNames, packageSurfaceExtension, packageSurfaceFactsKey,
  printNode, queryingContractVersion, requireQuerySession, resolveConsumerTarget, sourceTreeQuery,
  type CompilerNode, type CompilerSymbol, type FactQuery, type PackageSurfaceFacts, type QuerySession, type Source,
  type PackageSurfaceQueryConfig,
} from "arch-engine/querying";
import { formatFindings } from "arch-engine/reporting";
import { createRepositoryFileQuery, formatFindings as formatCompatFindings, runArchitecture as compatRun } from "arch-engine/compat";
import { fileLinesFindings, hierarchyFindings, runRustArchitecture, topLevelModule } from "arch-engine/rules";
import { withArchitectureFixture } from "arch-engine/testing";

declare const importedFactKey: ImportFactKey<string>;
declare const requiredFactKey: RequireFactKey<string>;
const sharedFactKey: ImportFactKey<string> = requiredFactKey;
const sharedRequiredFactKey: RequireFactKey<string> = importedFactKey;

const version: 2 = queryingContractVersion;
const nativeQuery: FactQuery<string> = { key: { id: `typed-extension-v${version}` }, collect(context) {
  const session: QuerySession = requireQuerySession(context);
  const nodes: CompilerNode[] = [];
  for (const { filePath } of context.sourceModules) {
    const source: Source | undefined = session.sourceFor(filePath);
    if (source) for (const statement of source.statements) {
      if (session.ast.isImportDeclaration(statement)) nodes.push(statement.moduleSpecifier);
    }
  }
  return nodes.map((node) => session.resolutionOf(node).state);
} };
const query: FactQuery<string | undefined> = { key: { id: "typed-extension" }, collect(context) {
  const session = requireQuerySession(context);
  const { ast } = session;
  const { files } = context;
  const declared: ReadonlySet<string> = declaredPackageNames(files);
  // @ts-expect-error The mutable project adapter is no longer public.
  type Removed = import("arch-engine/querying").LegacyQueryContext;
  // @ts-expect-error A compiler session cannot be replaced with a project.
  void context.project;
  return context.sourceModules.flatMap(({ filePath }) => {
    const source = session.sourceFor(filePath);
    if (!source) return [];
    const consumer = canonicalPath(files, source.fileName);
    const [symbol]: readonly (CompilerSymbol | undefined)[] = session.moduleSymbols([source]);
    if (symbol) session.symbolDeclarations([symbol]);
    return source.statements.flatMap((node) => {
      if (!ast.isImportDeclaration(node) || !ast.isStringLiteralLikeNode(node.moduleSpecifier)) return [];
      const specifier = node.moduleSpecifier;
      const text: string = printNode(session, node);
      void [declared, text];
      // @ts-expect-error Module resolution requires a native literal, not its spelling.
      const detached: Parameters<typeof resolveConsumerTarget>[0]["specifier"] = specifier.text;
      return [resolveConsumerTarget({ session, files, consumer, specifier })];
    });
  });
} };
const config: ArchitectureConfig = {
  compilerOptions: { allowJs: true, checkJs: false },
  layers: [], queries: [sourceTreeQuery, nativeQuery, query], rules: [() => []], moduleKind: () => "production",
  compat: { strict: false }, sourceGlobs: ["src/**/*.ts"], sourceRoots: ["src"], tsConfigFilePath: "tsconfig.json",
};
withArchitectureFixture({ "src/value.ts": "import './sample.frag?raw'; export const value = true;", "src/sample.frag": "void main() {}" }, ({ rootDirectory }) =>
  formatFindings(config.rules.flatMap((rule) => rule(collectArchitectureFacts(rootDirectory, config)))));
const entities = (snapshot: Parameters<typeof openEngine>[0]): readonly Entity[] =>
  openEngine(snapshot, { providers: [typescript({ tsconfig: "tsconfig.json" })] }).query().files("src/**").declarations({ kind: "function" }).all().items;
const trace = (snapshot: Parameters<typeof openEngine>[0]): Explanation["trace"] =>
  openEngine(snapshot, { providers: [typescript({ tsconfig: "tsconfig.json" })] }).fromJSON([["files", "src/**"]]).explain().trace;
void [
  entities, trace, yaml, wgsl, sharedFactKey, sharedRequiredFactKey,
  LANGUAGE_REGISTRY, TREE_SITTER_TABLES, PYTHON_TREE_SITTER_TABLE, GO_TREE_SITTER_TABLE, RUBY_TREE_SITTER_TABLE,
  allSourceExtensions, knownLanguageIds, treeSitterLanguageEntries,
];
const rustPolicySites: readonly SiteKind[] = ["unsafe", "lint-attribute", "ignored-test"];
void rustPolicySites;
void [formatCompatFindings, compatRun, createRepositoryFileQuery, fileLinesFindings, hierarchyFindings, runRustArchitecture, topLevelModule];
const pythonEntry: LanguageEntry | undefined = getLanguage("python");
const javaCollector: LanguageCollectorKind | undefined = languageForPath("Main.java")?.collector;
const rubyGrammar: GrammarAssetMetadata | undefined = RUBY_TREE_SITTER_TABLE.language.grammar;
const goRow: TreeSitterTableRow | undefined = getTreeSitterTable("go");
const tsLoadOptions: TreeSitterLoadOptions = { wasmPath: grammarWasmPath("python") };
const tsFactsKey = treeSitterFactsKey(PYTHON_TREE_SITTER_TABLE.factsKey);
const tsProviderFromRuntime = (runtime: TreeSitterLanguageRuntime, options?: TreeSitterProviderOptions) =>
  createTreeSitterProvider(PYTHON_TREE_SITTER_TABLE, { ...options, runtime });
const loadPy = () => loadTreeSitterLanguage(PYTHON_TREE_SITTER_TABLE, tsLoadOptions);
const noGrammarProvider = unavailable("java", "Java files exist but no grammar is installed");
declare const tsFact: TreeSitterFact;
declare const tsFileFacts: TreeSitterFileFacts;
const packageSurfaceConfig: PackageSurfaceQueryConfig = { authoredRoot: "src" };
const samePackageSurfaceFacts = (facts: PackageSurfaceFacts): PackageSurfaceFacts => facts;
void [
  pythonEntry, javaCollector, rubyGrammar, goRow, tsFactsKey, tsProviderFromRuntime, loadPy, noGrammarProvider,
  tsFact, tsFileFacts, samePackageSurfaceFacts, createPackageSurfaceQuery(packageSurfaceConfig),
  packageSurfaceExtension(packageSurfaceConfig), packageSurfaceFactsKey,
];
const wgslProvider = (parser: WgslParser) => wgsl({ parser });
void wgslProvider;
const rustArchitectureOptions: RustArchitectureOptions = { attributeAnchoredSpans: true, rawProdLineCount: true };
const rustProviderOptions = (parser: RustParser): RustProviderOptions => ({
  ...rustArchitectureOptions, inlineUsePaths: true, parser,
});
const dependencies: DependenciesArg = { external: true };
void [rustArchitectureOptions, rustProviderOptions, dependencies];
