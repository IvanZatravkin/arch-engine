/** Purpose: The builder an agent, a rule or a stored anchor runs: steps in, an entity, a result, an explanation or a verdict out. */
import { type Evaluation } from "./evaluate";
import type { Entity, Limit, Result, StepCount, Touched } from "./schema";
import { type DeclarationsArg, type DependenciesArg, type ExtensionsArg, type FilesArg, type ImportsArg, type NamedFilter, type PackagesArg, type QueryJson, type RelationArg, type SitesArg, type Step, type WhereArg } from "./steps";
import type { Store } from "./store";
export interface Explanation {
    readonly v: 1;
    readonly snapshot: Result<Entity>["snapshot"];
    readonly dependencyTypes: Result<Entity>["dependencyTypes"];
    readonly count: number;
    readonly limits: readonly Limit[];
    readonly trace: readonly StepCount[];
}
/** `ok` is false when the count differs from `expected`, and also when a family was not collected: a missing fact is never a zero. */
export interface Expectation extends Explanation {
    readonly ok: boolean;
    readonly expected: number;
    readonly message: string;
}
export declare const blockingLimits: (steps: readonly Step[], limits: readonly Limit[]) => readonly Limit[];
export declare class Query {
    private readonly store;
    readonly steps: readonly Step[];
    private readonly observer?;
    /** `observer` sees every evaluation this query and the ones built from it run. */
    constructor(store: Store, steps?: readonly Step[], observer?: ((evaluation: Evaluation) => void) | undefined);
    private step;
    files(arg?: string | readonly string[] | FilesArg): Query;
    /** Existing non-code files, captured or not. Opens a query. */
    repositoryFiles(glob?: string): Query;
    packages(arg?: PackagesArg): Query;
    declarations(arg?: DeclarationsArg): Query;
    extensions(arg?: ExtensionsArg): Query;
    members(arg?: NamedFilter): Query;
    sites(arg?: SitesArg): Query;
    targets(arg?: RelationArg): Query;
    sources(arg?: RelationArg): Query;
    imports(arg?: ImportsArg): Query;
    importedBy(arg?: ImportsArg): Query;
    /** Modules reached through imports and re-exports at any depth. */
    reachable(arg?: ImportsArg): Query;
    heritage(kind: "extends" | "implements"): Query;
    container(): Query;
    dependencies(arg?: DependenciesArg): Query;
    where(arg: WhereArg): Query;
    provider(name: string): Query;
    toJSON(): QueryJson;
    toString(): string;
    private run;
    private explanationOf;
    private resultOf;
    all(): Result<Entity>;
    explain(): Explanation;
    /** The result and everything the steps looked at on the way, from one evaluation. */
    inspect(): {
        readonly result: Result<Entity>;
        readonly touched: Touched;
        readonly selection?: readonly Entity[];
    };
    /** The result with its single entity, or a `QueryError` saying why there is not exactly one. */
    oneResult(): Result<Entity>;
    one(): Entity;
    expect(expected: number): Expectation;
    static fromJSON(store: Store, json: string | QueryJson | readonly unknown[], observer?: (evaluation: Evaluation) => void): Query;
}
