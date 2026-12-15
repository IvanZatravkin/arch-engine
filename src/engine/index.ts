/** Purpose: Expose the query engine: open a snapshot, build or load a step list, run it. */
export { clearStoreCache, createMemoryStoreCache, storeCacheKey } from "./cache";
export type { CachedCatalogEntries, CachedProviderPayload, CachedStorePayload, ProviderCacheDescriptor, StoreCache } from "./cache";
export { QueryError } from "./errors";
export type { QueryErrorCode } from "./errors";
export { queryModel } from "./compat";
export { engineExtension } from "./extensions";
export type { EngineExtension, EngineExtensionOutput } from "./extensions";
export { isProviderSource, openEngine, providerGlobs, readLimits, rust, typescript, unavailable } from "./open";
export type { RustModuleKindRule, RustProviderOptions } from "./rust-provider";
export type { Engine, EngineOptions, EngineProvider, EngineProviderName, Graph } from "./open";
export type { ConfigureTypeScript, OpenTypeScript, ReadLimits, TypeScriptProviderOptions } from "./typescript-options";
export { Query } from "./query";
export type { Explanation, Expectation } from "./query";
export type { Evaluation } from "./evaluate";
export { relationKey } from "./schema";
export { yaml, YAML_PARSER_ASSET, yamlFactsKey } from "../yaml";
export type { YamlFileFacts, YamlOptions, YamlPathFact } from "../yaml";
export { python, PYTHON_PARSER_ASSET, pythonFactsKey } from "../python";
export type { PythonFact, PythonFileFacts, PythonOptions, PythonParser } from "../python";
export { go, GO_PARSER_ASSET, goFactsKey } from "../go";
export type { GoFact, GoFileFacts, GoOptions, GoParser } from "../go";
export { wgsl } from "../wgsl";
export type { WgslProviderOptions } from "../wgsl";
export type { WgslComposeRule, WgslPreambleSource } from "../wgsl";
export { RUST_PARSER_ASSET, rustParserWasmPath } from "../rust";
export type {
  AttrMap, AttrScalar, Attrs, AttrValue, ConsumerRelationKind, Entity, EntityKind, Limit, LimitScope, Location, Relation, RelationKind, Result, SiteKind, StepCount, Touched,
} from "./schema";
export { parseQuery, serialiseQuery } from "./steps";
export type { DependenciesArg, ExtensionsArg, JoinArg, LimitArg, OrderByArg, PackagesArg, QueryJson, RelationArg, Step, WhereArg } from "./steps";
