import { collectArchitectureFacts, type ArchitectureConfig } from "arch-engine/core";
import type { FactKey as ImportFactKey } from "arch-engine/querying";
import type { FactKey as RequireFactKey } from "arch-engine/querying" with { "resolution-mode": "require" };
import {
  GO_PARSER_ASSET as engineGoAsset, go as engineGo, goFactsKey, openEngine, python, typescript, yaml,
  type DependenciesArg, type Entity, type Explanation, type GoFact, type GoFileFacts, type GoOptions as EngineGoOptions,
  type GoParser as EngineGoParser, type RustProviderOptions, type SiteKind,
} from "arch-engine/engine";
import { go, type GoParser } from "arch-engine/go";
import { python as pythonSubpath, type PythonParser } from "arch-engine/python";
import { wgsl, type WgslParser } from "arch-engine/wgsl";
import type { RustArchitectureOptions, RustParser } from "arch-engine/rust";
import {
  canonicalPath, createPackageSurfaceQuery, declaredPackageNames, packageSurfaceExtension, packageSurfaceFactsKey,
  resolveConsumerTarget, sourceTreeQuery, requireQueryProject, type FactQuery, type PackageSurfaceFacts,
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

const query: FactQuery<string | undefined> = { key: { id: "typed-extension" }, collect(context) {
  const project = requireQueryProject(context);
  const declaredPackages = declaredPackageNames(context.files);
  return project.getSourceFiles().flatMap((file) => file.getImportDeclarations().map((declaration) =>
    resolveConsumerTarget({ compilerOptions: project.getCompilerOptions(), declaredPackages,
      consumer: canonicalPath(context.files, file.getFilePath()), files: context.files, importer: file.compilerNode,
      rootDirectory: context.rootDirectory, specifier: declaration.getModuleSpecifier().compilerNode })));
} };
const config: ArchitectureConfig = {
  layers: [], queries: [sourceTreeQuery, query], rules: [() => []], moduleKind: () => "production",
  compat: { strict: false }, sourceGlobs: ["src/**/*.ts"], sourceRoots: ["src"], tsConfigFilePath: "tsconfig.json",
};
withArchitectureFixture({ "src/value.ts": "import './sample.frag?raw'; export const value = true;", "src/sample.frag": "void main() {}" }, ({ rootDirectory }) =>
  formatFindings(config.rules.flatMap((rule) => rule(collectArchitectureFacts(rootDirectory, config)))));
const entities = (snapshot: Parameters<typeof openEngine>[0]): readonly Entity[] =>
  openEngine(snapshot, { providers: [typescript({ tsconfig: "tsconfig.json" })] }).query().files("src/**").declarations({ kind: "function" }).all().items;
const trace = (snapshot: Parameters<typeof openEngine>[0]): Explanation["trace"] =>
  openEngine(snapshot, { providers: [typescript({ tsconfig: "tsconfig.json" })] }).fromJSON([["files", "src/**"]]).explain().trace;
void [entities, trace, yaml, go, wgsl, python, sharedFactKey, sharedRequiredFactKey];
const rustPolicySites: readonly SiteKind[] = ["unsafe", "lint-attribute", "ignored-test"];
void rustPolicySites;
void [formatCompatFindings, compatRun, createRepositoryFileQuery, fileLinesFindings, hierarchyFindings, runRustArchitecture, topLevelModule];
const goProvider = (parser: GoParser) => go({ parser });
void goProvider;
const sameGoParser = (parser: GoParser): EngineGoParser => parser;
const engineGoProvider = (options: EngineGoOptions) => engineGo(options);
const sameGoFact = (fact: GoFact): GoFact => fact;
const sameGoFileFacts = (facts: GoFileFacts): GoFileFacts => facts;
const packageSurfaceConfig: PackageSurfaceQueryConfig = { authoredRoot: "src" };
const samePackageSurfaceFacts = (facts: PackageSurfaceFacts): PackageSurfaceFacts => facts;
void [engineGoAsset, goFactsKey, sameGoParser, engineGoProvider, sameGoFact, sameGoFileFacts, samePackageSurfaceFacts,
  createPackageSurfaceQuery(packageSurfaceConfig), packageSurfaceExtension(packageSurfaceConfig), packageSurfaceFactsKey];
const wgslProvider = (parser: WgslParser) => wgsl({ parser });
void wgslProvider;
const pythonProvider = (parser: PythonParser) => pythonSubpath({ parser });
void pythonProvider;
const rustArchitectureOptions: RustArchitectureOptions = { attributeAnchoredSpans: true, rawProdLineCount: true };
const rustProviderOptions = (parser: RustParser): RustProviderOptions => ({
  ...rustArchitectureOptions, inlineUsePaths: true, parser,
});
const dependencies: DependenciesArg = { external: true };
void [rustArchitectureOptions, rustProviderOptions, dependencies];
