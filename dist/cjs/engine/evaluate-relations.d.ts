import type { ConsumerRelationKind, Entity, Relation, RelationKind } from "./schema";
import type { SitesArg, Step } from "./steps";
import type { Store } from "./store";
export declare const TARGETS: readonly RelationKind[];
export declare const IMPORTS: readonly RelationKind[];
export declare const EXTENSION_RELATIONS: ReadonlySet<string>;
export declare const IMPORT_SITE_KINDS: Set<string>;
export declare const consumerRelations: (kind: ConsumerRelationKind | undefined) => readonly RelationKind[];
export declare const relationMatchesRole: (relation: Relation, role: string | undefined) => boolean;
export declare const isReverseStep: (step: Step) => boolean;
export declare const ordered: (entities: Iterable<Entity>) => Entity[];
export declare const ofKind: (store: Store, input: readonly Entity[] | undefined, kind: Entity["kind"]) => readonly Entity[];
export declare const modulesOf: (store: Store, input: readonly Entity[]) => Entity[];
export declare const cratesFor: (store: Store, input: readonly Entity[] | undefined) => readonly Entity[];
export declare const crateDependencies: (store: Store, input: readonly Entity[] | undefined, external: boolean | undefined) => Relation[];
export declare const importFilter: (relations: readonly Relation[], typeOnly: boolean | undefined, external: boolean | undefined) => Relation[];
export declare const follow: (store: Store, modules: readonly Entity[], reverse: boolean, typeOnly: boolean | undefined, external: boolean | undefined) => Entity[];
export declare const reachable: (store: Store, start: readonly Entity[], typeOnly: boolean | undefined, external: boolean | undefined) => Entity[];
export declare const importSources: (store: Store, input: readonly Entity[], external: boolean | undefined) => Entity[];
export declare const siteMatches: (site: Entity, arg: SitesArg) => boolean;
export declare const importRelationsForSites: (store: Store, sites: readonly Entity[]) => Relation[];
export declare const targetsOf: (store: Store, site: Entity, target: {
    readonly name?: string;
    readonly file?: string;
}) => Relation[];
/** The relations a step walked from its input to its output; the steps that only filter or climb walk none. */
export declare const walked: (store: Store, step: Step, input: readonly Entity[], output: readonly Entity[]) => Relation[];
