/** Purpose: Hold every provider's entities and relations in one indexed store the evaluator walks. */
import type { FactProvenance } from "../snapshot";
import { allSourceExtensions } from "../languages";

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

const escapeExtension = (extension: string): string => extension.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const codePath = new RegExp(`\\.(?:${allSourceExtensions().map(escapeExtension).join("|")})$`, "iu");

export class Store {
  private readonly entityById = new Map<string, Entity>();
  private readonly entitiesByKind = new Map<EntityKind, Entity[]>();
  private readonly outgoingBy = new Map<string, Relation[]>();
  private readonly incomingBy = new Map<string, Relation[]>();
  private readonly bySiteMap = new Map<string, Relation[]>();
  private readonly moduleByFile = new Map<string, Entity>();
  private repositoryCache: readonly Entity[] | undefined;
  readonly providers: readonly string[];
  readonly collected = new Map<string, ReadonlySet<string>>();
  readonly universe = new Map<string, readonly string[]>();
  readonly sourceGlobs = new Map<string, readonly string[]>();
  readonly excludedDirectories = new Map<string, readonly string[]>();
  /** Limits that hold for the whole run or name a file; the evaluator selects the ones in a query's scope. */
  readonly limits: Limit[] = [];
  private readonly limitFamilies = new Map<Limit, readonly string[]>();
  private readonly limitScopes = new Map<Limit, LimitScope>();

  constructor(
    outputs: readonly ProviderOutput[],
    readonly provenance: FactProvenance,
    /** Existing non-module files, read on first use; undefined when the run has no file listing. */
    private readonly repository?: () => readonly Entity[],
  ) {
    this.providers = outputs.map(({ provider }) => provider);
    for (const output of outputs) {
      this.collected.set(output.provider, output.collected);
      this.universe.set(output.provider, output.universe);
      if (output.sourceGlobs !== undefined) this.sourceGlobs.set(output.provider, output.sourceGlobs);
      if (output.excludedDirectories !== undefined) this.excludedDirectories.set(output.provider, output.excludedDirectories);
      this.limits.push(...output.limits);
      for (const [limit, families] of output.limitFamilies ?? []) this.limitFamilies.set(limit, families);
      for (const [limit, scope] of output.limitScopes ?? []) this.limitScopes.set(limit, scope);
      for (const entity of output.entities) {
        if (this.entityById.has(entity.id)) continue;
        this.entityById.set(entity.id, entity);
        const byKind = this.entitiesByKind.get(entity.kind);
        if (byKind === undefined) this.entitiesByKind.set(entity.kind, [entity]);
        else byKind.push(entity);
        if (entity.kind === "module") this.moduleByFile.set(entity.location.file, entity);
      }
      for (const relation of output.relations) {
        const outgoing = this.outgoingBy.get(relation.from);
        if (outgoing === undefined) this.outgoingBy.set(relation.from, [relation]);
        else outgoing.push(relation);
        if (relation.to !== undefined) {
          const incoming = this.incomingBy.get(relation.to);
          if (incoming === undefined) this.incomingBy.set(relation.to, [relation]);
          else incoming.push(relation);
        }
        if (relation.site !== undefined) {
          const bySite = this.bySiteMap.get(relation.site);
          if (bySite === undefined) this.bySiteMap.set(relation.site, [relation]);
          else bySite.push(relation);
        }
      }
    }
    for (const { path, reason, kind } of provenance.limits) {
      if (kind === "directory" || kind === "symlink" || codePath.test(path)) this.limits.push({
        detail: `${path} was not captured (${reason}); its facts are missing`,
        kind: "uncaptured", location: { file: path }, pathKind: kind,
      });
    }
  }

  get hasRepositoryFiles(): boolean {
    return this.repository !== undefined;
  }

  familiesOf(limit: Limit): readonly string[] | undefined {
    return this.scopeOf(limit)?.families;
  }

  scopeOf(limit: Limit): LimitScope | undefined {
    const scope = this.limitScopes.get(limit);
    const families = scope?.families ?? this.limitFamilies.get(limit);
    if (families === undefined) return undefined;
    return { ...(scope ?? {}), families };
  }

  repositoryFiles(): readonly Entity[] {
    this.repositoryCache ??= this.repository?.() ?? [];
    return this.repositoryCache;
  }

  ofKind(kind: EntityKind): readonly Entity[] {
    return this.entitiesByKind.get(kind) ?? [];
  }

  /** Every relation of the given kinds, in the order the providers listed them. */
  relations(kinds: readonly RelationKind[]): readonly Relation[] {
    return [...this.outgoingBy.values()].flat().filter(({ kind }) => kinds.includes(kind));
  }

  get(id: string): Entity | undefined {
    return this.entityById.get(id);
  }

  outgoing(id: string, kinds: readonly RelationKind[]): readonly Relation[] {
    return (this.outgoingBy.get(id) ?? []).filter(({ kind }) => kinds.includes(kind));
  }

  incoming(id: string, kinds: readonly RelationKind[]): readonly Relation[] {
    return (this.incomingBy.get(id) ?? []).filter(({ kind }) => kinds.includes(kind));
  }

  bySite(siteId: string, kinds: readonly RelationKind[]): readonly Relation[] {
    return (this.bySiteMap.get(siteId) ?? []).filter(({ kind }) => kinds.includes(kind));
  }

  /** The module that holds an entity, by file; the entity itself when it is a module. */
  moduleOf(entity: Entity): Entity | undefined {
    return this.moduleByFile.get(entity.location.file);
  }

  /** Everything the entities contain, at any depth, not the entities themselves. */
  descendants(entities: readonly Entity[]): Entity[] {
    const found = new Map<string, Entity>();
    const visit = (id: string): void => {
      for (const { to } of this.outgoing(id, ["contains"])) {
        const child = to === undefined ? undefined : this.entityById.get(to);
        if (child === undefined || found.has(child.id)) continue;
        found.set(child.id, child);
        visit(child.id);
      }
    };
    for (const { id } of entities) visit(id);
    return [...found.values()];
  }

  parent(entity: Entity): Entity | undefined {
    const [parent] = this.incoming(entity.id, ["contains"]);
    return parent === undefined ? undefined : this.entityById.get(parent.from);
  }
}
