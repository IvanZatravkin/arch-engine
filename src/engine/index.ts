/** Purpose: Expose the query engine: open a snapshot, build or load a step list, run it. */
export { clearStoreCache, createMemoryStoreCache, storeCacheKey } from "./cache";
export type { CachedCatalogEntries, CachedProviderPayload, CachedStorePayload, ProviderCacheDescriptor, StoreCache } from "./cache";
export { compilerIdentity } from "./compiler-identity";
export { QueryError } from "./errors";
export type { QueryErrorCode } from "./errors";
export { queryModel } from "./compat";
export { engineExtension } from "./extensions";
export type { EngineExtension, EngineExtensionOutput } from "./extensions";
export { ProviderUnavailable, isProviderSource, openEngine, providerGlobs, readLimits, rust, typescript, unavailable } from "./open";
export type { RustModuleKindRule, RustProviderOptions } from "./rust-provider";
export type { Engine, EngineOptions, EngineProvider, EngineProviderName, Graph } from "./open";
export type { BuiltInProviderName } from "./provider";
export { withTypeScriptScope, type TypeScriptScope, type TypeScriptScopeOptions } from "./typescript";
export type { ConfigureTypeScript, OpenTypeScript, ReadLimits, TypeScriptProviderOptions } from "./typescript-options";
export { Query } from "./query";
export type { Explanation, Expectation } from "./query";
export type { Evaluation } from "./evaluate";
export { relationKey } from "./schema";
export { yaml, YAML_PARSER_ASSET, yamlFactsKey } from "../yaml";
export type { YamlFileFacts, YamlOptions, YamlPathFact } from "../yaml";
export { wgsl } from "../wgsl";
export type { WgslProviderOptions } from "../wgsl";
export type { WgslComposeRule, WgslPreambleSource } from "../wgsl";
export { RUST_PARSER_ASSET, rustParserWasmPath } from "../rust";
export type {
  AttrMap, AttrScalar, Attrs, AttrValue, CallResolutionReason, ConsumerRelationKind, Entity, EntityKind, Limit, LimitScope, Location, Relation, RelationKind, Result, SiteKind, StepCount, Touched,
} from "./schema";
export { parseQuery, serialiseQuery } from "./steps";
export type { DependenciesArg, ExtensionsArg, JoinArg, LimitArg, OrderByArg, PackagesArg, QueryJson, RelationArg, Step, WhereArg } from "./steps";
export {
  GO_GRAMMAR_ASSET, LANGUAGE_REGISTRY, PYTHON_GRAMMAR_ASSET, RUBY_GRAMMAR_ASSET, RUST_GRAMMAR_ASSET,
  allSourceExtensions, getLanguage, knownLanguageIds, languageForPath, treeSitterLanguageEntries,
} from "../languages";
export type { GrammarAssetMetadata, LanguageCollectorKind, LanguageEntry } from "../languages";
export {
  GO_TREE_SITTER_TABLE, PYTHON_TREE_SITTER_TABLE, RUBY_TREE_SITTER_TABLE, TREE_SITTER_TABLES,
  clearTreeSitterRuntimeCache, collectTreeSitterFile, createTreeSitterProvider, getTreeSitterTable,
  grammarWasmPath, loadTreeSitterLanguage, normaliseTreeSitter, treeSitterFactsKey,
} from "../tree-sitter";
export type {
  TreeSitterDefinitionFact, TreeSitterFact, TreeSitterFileFacts, TreeSitterLanguageRuntime,
  TreeSitterLoadOptions, TreeSitterParentRef, TreeSitterParserLike, TreeSitterProviderOptions,
  TreeSitterQueryLike, TreeSitterSiteFact, TreeSitterTableRow,
} from "../tree-sitter";
export type {
  TreeSitterScopeResolver, TreeSitterScopeResolverInput, TreeSitterScopeResolverOutput,
} from "../tree-sitter/types";
