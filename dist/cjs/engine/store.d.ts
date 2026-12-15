/** Purpose: Hold every provider's entities and relations in one indexed store the evaluator walks. */
import type { FactProvenance } from "../snapshot";
import type { Entity, EntityKind, Limit, LimitScope, Relation, RelationKind } from "./schema";
/** What one provider contributes. `collected` names the families it can answer; a family it lacks is never an empty answer. */
export interface ProviderOutput {
    readonly provider: string;
    readonly entities: readonly Entity[];
    readonly relations: readonly Relation[];
    readonly limits: readonly Limit[];
    readonly limitFamilies?: ReadonlyMap<Limit, readonly string[]>;
    readonly limitScopes?: ReadonlyMap<Limit, LimitScope>;
    readonly collected: ReadonlySet<string>;
    /** Source-selection rules used to decide whether omitted directories could hide this provider's inputs. */
    readonly sourceGlobs?: readonly string[];
    readonly excludedDirectories?: readonly string[];
    /** Every source file the provider covers, or was meant to cover when it failed. */
    readonly universe: readonly string[];
}
export declare class Store {
    readonly provenance: FactProvenance;
    /** Existing non-module files, read on first use; undefined when the run has no file listing. */
    private readonly repository?;
    private readonly entityById;
    private readonly entitiesByKind;
    private readonly outgoingBy;
    private readonly incomingBy;
    private readonly bySiteMap;
    private readonly moduleByFile;
    private repositoryCache;
    readonly providers: readonly string[];
    readonly collected: Map<string, ReadonlySet<string>>;
    readonly universe: Map<string, readonly string[]>;
    readonly sourceGlobs: Map<string, readonly string[]>;
    readonly excludedDirectories: Map<string, readonly string[]>;
    /** Limits that hold for the whole run or name a file; the evaluator selects the ones in a query's scope. */
    readonly limits: Limit[];
    private readonly limitFamilies;
    private readonly limitScopes;
    constructor(outputs: readonly ProviderOutput[], provenance: FactProvenance, 
    /** Existing non-module files, read on first use; undefined when the run has no file listing. */
    repository?: (() => readonly Entity[]) | undefined);
    get hasRepositoryFiles(): boolean;
    familiesOf(limit: Limit): readonly string[] | undefined;
    scopeOf(limit: Limit): LimitScope | undefined;
    repositoryFiles(): readonly Entity[];
    ofKind(kind: EntityKind): readonly Entity[];
    /** Every relation of the given kinds, in the order the providers listed them. */
    relations(kinds: readonly RelationKind[]): readonly Relation[];
    get(id: string): Entity | undefined;
    outgoing(id: string, kinds: readonly RelationKind[]): readonly Relation[];
    incoming(id: string, kinds: readonly RelationKind[]): readonly Relation[];
    bySite(siteId: string, kinds: readonly RelationKind[]): readonly Relation[];
    /** The module that holds an entity, by file; the entity itself when it is a module. */
    moduleOf(entity: Entity): Entity | undefined;
    /** Everything the entities contain, at any depth, not the entities themselves. */
    descendants(entities: readonly Entity[]): Entity[];
    parent(entity: Entity): Entity | undefined;
}
