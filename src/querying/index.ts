/** Purpose: Define the typed, verdict-free facts exposed by the query engine. */
import type { FactProvenance, SnapshotFileSystem } from "../snapshot";
import type { SourceModuleInput, SourceTreeFacts } from "./source-tree-facts";
import type { QuerySession } from "./ts7-session";
import type { TypeScriptCollection } from "./typescript-evidence";

declare const factType: unique symbol;

export interface FactKey<TFact> {
  readonly id: string;
  readonly [factType]?: TFact;
}

export interface QueryContext {
  /** Include require/import-equals relations; false retains an ESM-only observation scope. */
  readonly collectCommonJs?: boolean;
  readonly includeDeclarationSignatures?: boolean;
  /** Adds `endLine`/`endColumn` (1-based, exclusive) to declarations, relation evidence and module edges, and the written operand to symbol relations. */
  readonly includeEndPositions?: boolean;
  readonly includeHeritageKinds?: boolean;
  readonly includeNestedDeclarations?: boolean;
  readonly includeOutOfScopeEdges?: boolean;
  readonly includeResourceEdges?: boolean;
  readonly includeSymbolRelations?: boolean;
  readonly includeTypeImportEdges?: boolean;
  /** The only file access: every reader asks the snapshot, never the disk. */
  readonly files: SnapshotFileSystem;
  readonly layers: readonly { name: string; root: string }[];
  readonly session?: QuerySession;
  /** Canonical TypeScript observations and declaration identity for this collection. */
  readonly typescript?: TypeScriptCollection;
  readonly rootDirectory: string;
  readonly sourceModules: readonly SourceModuleInput[];
  readonly sourceRoots: readonly string[];
  /** Throw on limits (unresolved imports, uncaptured files) instead of recording them. */
  readonly strict?: boolean;
  readonly uncapturedSources?: readonly string[];
}

export interface FactQuery<TFact> {
  /** Files beyond sources and configuration whose text this query reads, so the capture takes them. */
  readonly captures?: (filePath: string) => boolean;
  readonly key: FactKey<TFact>;
  /** Stable description of this query's behavior; omit it to disable store reuse for its provider. */
  readonly cacheKey?: string;
  collect(context: QueryContext): readonly TFact[];
}

export interface FactCatalog {
  /** The snapshot every fact in this catalog was read from, how dependency types were served, and what was not captured. */
  readonly provenance: FactProvenance;
  readonly uncapturedSources?: readonly string[];
  has(key: FactKey<unknown>): boolean;
  read<TFact>(key: FactKey<TFact>): readonly TFact[];
}

export const defineFactKey = <TFact>(id: string): FactKey<TFact> => ({ id });

export const queryingContractVersion = 2;
export { requireQuerySession, type QuerySession } from "./ts7-session";
export type {
  CompilerDiagnostic,
  CompilerSignature,
  CompilerSymbol,
  CompilerType,
  SignatureParts,
  SymbolLocation,
  TypeGroup,
  TypeLocation,
  TypeMembers,
} from "./ts7-session-semantics";

export type { SourceModuleKind } from "./source-tree";
export type {
  ClassFact,
  ConsumerEdgeFact,
  DeclarationRef,
  ExportFact,
  InheritanceFact,
  ObjectMapEntryFact,
  ObjectMapFact,
  RustCrateRootKind,
  RustUseResolution,
  RustUseSiteFact,
  SourceDeclarationFact,
  SourceDeclarationKind,
  SourceDirectoryFact,
  SourceModuleAst,
  SourceModuleFact,
  SourceModuleInput,
  SourceTreeFacts,
  SymbolDeclarationRef,
  SymbolRelationFact,
  SymbolRelationKind,
  UnresolvedImportFact,
} from "./source-tree-facts";

export const sourceTreeFactsKey = defineFactKey<SourceTreeFacts>("source-tree");

export const collectFactCatalog = (
  context: QueryContext,
  queries: readonly FactQuery<unknown>[],
): FactCatalog => {
  const ids = new Set<string>();
  const facts = new Map<string, readonly unknown[]>();
  for (const query of queries) {
    if (ids.has(query.key.id)) throw new Error(`Duplicate fact query key: ${query.key.id}`);
    ids.add(query.key.id);
    facts.set(query.key.id, query.collect(context));
  }
  return {
    has: (key) => facts.has(key.id),
    provenance: context.files.provenance,
    ...(context.uncapturedSources === undefined ? {} : { uncapturedSources: context.uncapturedSources }),
    read: <TFact>(key: FactKey<TFact>): readonly TFact[] =>
      (facts.get(key.id) ?? []) as readonly TFact[],
  };
};

export { CodebaseModel, createCodebaseModel } from "./model";
export { createJsxQuery } from "./jsx";
export type { JsxAttributeFact, JsxElementFact, JsxQueryConfig } from "./jsx";
export { createRepositoryFileQuery, repositoryFiles } from "./repository-files";
export type { RepositoryFileFact, RepositoryFileQueryConfig } from "./repository-files";
export { createRepositoryTreeQuery } from "./repository-tree";
export type { RepositoryDirectoryFact, RepositoryTreeQueryConfig } from "./repository-tree";
export { RepositoryFileMetrics } from "./RepositoryFileMetrics";
export { isRepositoryFilePath } from "./isRepositoryFilePath";
export { canonicalPath, declaredPackageNames, resolveConsumerTarget } from "./source-resolution";
export { blankQueryIdError, diagnosticError, diagnosticMessage, parseDiagnostic } from "./diagnostic";
export type { Diagnosis } from "./diagnostic";
export {
  createStyleQuery,
  styleCapabilitySignature,
  stylePropertySignature,
  styleProvenanceExtension,
} from "./style-query";
export type {
  StyleAttributeSelector,
  StyleDefinitionFact,
  StylePropertyFact,
  StylePropertyOrigin,
  StyleQueryConfig,
  StyleScalar,
  StyleSelectorPredicate,
} from "./style-query";
export { consumersOf, isRuntimeModule, publicModulePaths, sourceTreeQuery } from "./source-tree";
export type { PackageExportSelector, SymbolIdentity } from "./ts7-symbols";
export { createValueFlowQuery } from "./value-flow";
export type {
  CallResultFlowFact,
  CallResultSelector,
  ValueConsumptionFact,
  ValueFlowQueryConfig,
} from "./value-flow";
export { createPackageSurfaceQuery, packageSurfaceExtension, packageSurfaceFactsKey } from "./package-surface";
export type {
  PackageAliasFact, PackageDeclarationFact, PackageEntryFact, PackageEntryState, PackageLocation, PackageSurfaceConfig,
  PackageSurfaceFacts, PackageSurfaceQueryConfig,
} from "./package-surface";
export { printNode, semanticFingerprint, semanticSyntax, type SemanticSyntax, type SemanticVariant } from "./content-evidence";
export type {
  CompilerNode,
  DeclarationEvidence,
  DeclarationKind,
  DeclRef,
  ModuleObservation,
  ModuleTarget,
  ReviewSourceTree,
  Source,
  Span,
  SymbolObservation,
  TypeScriptCollection,
  TypeScriptEvidence,
} from "./typescript-evidence";
