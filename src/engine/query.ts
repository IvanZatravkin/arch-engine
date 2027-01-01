/** Purpose: The builder an agent, a rule or a stored anchor runs: steps in, an entity, a result, an explanation or a verdict out. */
import { evaluate, type Evaluation } from "./evaluate";
import { QueryError, failureMessage } from "./errors";
import type { Entity, Limit, Result, StepCount, Touched } from "./schema";
import { MAX_PLACES, placeOf } from "./schema";
import { checkStep, parseQuery, queryJson, serialiseQuery, type DeclarationsArg, type DependenciesArg, type ExtensionsArg, type FilesArg, type ImportsArg, type NamedFilter, type PackagesArg, type QueryJson, type RelationArg, type SitesArg, type Step, type WhereArg } from "./steps";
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

const hintFor = (step: Step | undefined): string => {
  switch (step?.[0]) {
    case "declarations": return "Narrow with files(...) or qualifiedName.";
    case "sites": return "Narrow with a target, text, or the declarations(...) that hold the sites.";
    case "files": return "Narrow the glob, or add a kind.";
    default: return "Narrow with files(...) or where({attrs}).";
  }
};

const EXTENSION_RELATIONS: ReadonlySet<string> = new Set(["extension-link", "exposes", "entry-module", "style-origin"]);
const FILTER_STEPS = new Set(["where", "provider", "orderBy", "limit"]);
const canProduceImportSites = (step: Step | undefined): boolean => step?.[0] === "sites" &&
  (step[1]?.kind === undefined || step[1]?.kind === "import" || step[1]?.kind === "use");

const checksUseResolution = (steps: readonly Step[]): boolean => steps.some((step, index) => {
  const [name, arg] = step;
  const relation = arg as RelationArg | undefined;
  const producer = name === "targets"
    ? steps.slice(0, index).reverse().find(([previous]) => !FILTER_STEPS.has(previous))
    : undefined;
  return name === "imports" || name === "importedBy" || name === "reachable" ||
    (name === "targets" && (relation?.kind === "imports" || relation?.kind === "re-exports" ||
      (relation?.kind === undefined && canProduceImportSites(producer)))) ||
    (name === "sources" && (relation?.kind === undefined || !EXTENSION_RELATIONS.has(relation.kind)));
});

export const blockingLimits = (steps: readonly Step[], limits: readonly Limit[]): readonly Limit[] => {
  const resolution = checksUseResolution(steps);
  return limits.filter(({ kind }) =>
    kind === "not-collected" || kind === "uncaptured" || kind === "parse-error" || kind === "unresolved-call" ||
    ((kind === "unresolved-use" || kind === "unresolved-import") && resolution));
};

export class Query {
  /** `observer` sees every evaluation this query and the ones built from it run. */
  constructor(private readonly store: Store, readonly steps: readonly Step[] = [], private readonly observer?: (evaluation: Evaluation) => void) {}

  private step(...raw: readonly [string] | readonly [string, unknown]): Query {
    return new Query(this.store, [...this.steps, checkStep(raw[1] === undefined ? [raw[0]] : raw, this.steps.length)], this.observer);
  }

  files(arg?: string | readonly string[] | FilesArg): Query { return this.step("files", arg); }
  /** Existing non-code files, captured or not. Opens a query. */
  repositoryFiles(glob?: string): Query { return this.step("repositoryFiles", glob); }
  packages(arg?: PackagesArg): Query { return this.step("packages", arg); }
  declarations(arg?: DeclarationsArg): Query { return this.step("declarations", arg); }
  extensions(arg?: ExtensionsArg): Query { return this.step("extensions", arg); }
  members(arg?: NamedFilter): Query { return this.step("members", arg); }
  sites(arg?: SitesArg): Query { return this.step("sites", arg); }
  targets(arg?: RelationArg): Query { return this.step("targets", arg); }
  sources(arg?: RelationArg): Query { return this.step("sources", arg); }
  imports(arg?: ImportsArg): Query { return this.step("imports", arg); }
  importedBy(arg?: ImportsArg): Query { return this.step("importedBy", arg); }
  /** Modules reached through imports and re-exports at any depth. */
  reachable(arg?: ImportsArg): Query { return this.step("reachable", arg); }
  heritage(kind: "extends" | "implements"): Query { return this.step("heritage", kind); }
  container(): Query { return this.step("container"); }
  dependencies(arg?: DependenciesArg): Query { return this.step("dependencies", arg); }
  where(arg: WhereArg): Query { return this.step("where", arg); }
  provider(name: string): Query { return this.step("provider", name); }

  toJSON(): QueryJson { return queryJson(this.steps); }
  toString(): string { return serialiseQuery(this.steps); }

  private run(): Evaluation {
    if (this.steps.length === 0) throw new QueryError("invalid-step", "A query needs at least one step.");
    const evaluation = evaluate(this.store, this.steps);
    this.observer?.(evaluation);
    return evaluation;
  }

  private explanationOf({ items, limits, trace }: Evaluation): Explanation {
    const { dependencyTypes, snapshot } = this.store.provenance;
    return { count: items.length, dependencyTypes, limits, snapshot, trace, v: 1 };
  }

  private resultOf(evaluation: Evaluation): Result<Entity> {
    const { dependencyTypes, snapshot } = this.store.provenance;
    return { dependencyTypes, items: evaluation.items, limits: evaluation.limits, snapshot, trace: evaluation.trace, v: 1 };
  }

  all(): Result<Entity> { return this.resultOf(this.run()); }

  explain(): Explanation { return this.explanationOf(this.run()); }

  /** The result and everything the steps looked at on the way, from one evaluation. */
  inspect(): { readonly result: Result<Entity>; readonly touched: Touched; readonly selection?: readonly Entity[] } {
    const evaluation = this.run();
    return { result: this.resultOf(evaluation), touched: evaluation.touched,
      ...(evaluation.selection === undefined ? {} : { selection: evaluation.selection }) };
  }

  /** The result with its single entity, or a `QueryError` saying why there is not exactly one. */
  oneResult(): Result<Entity> {
    const evaluation = this.run();
    const { items, limits, trace } = evaluation;
    const missing = blockingLimits(this.steps, limits);
    const places = items.slice(0, MAX_PLACES).map(({ location }) => placeOf(location));
    const fail = (code: "none" | "several" | "not-collected", verdict: string, hint?: string): never => {
      throw new QueryError(code, failureMessage(verdict, trace, limits, hint), trace, places, limits, hint);
    };
    if (missing.length > 0) {
      return fail("not-collected", `Cannot certify a single result: ${missing.map(({ detail }) => detail).join("; ")}.`);
    }
    if (items.length === 0) {
      const empty = trace.find(({ count }) => count === 0);
      return fail("none", `Expected one result, got 0: step ${empty?.step} ${empty?.label} found nothing.`);
    }
    if (items.length > 1) {
      return fail("several", `Expected one result, got ${items.length} after step ${trace.length} of ${trace.length}.`, hintFor(this.steps.at(-1)));
    }
    return this.resultOf(evaluation);
  }

  one(): Entity { return this.oneResult().items[0]; }

  expect(expected: number): Expectation {
    const explanation = this.explanationOf(this.run());
    const missing = blockingLimits(this.steps, explanation.limits);
    const ok = explanation.count === expected && missing.length === 0;
    const verdict = missing.length > 0
      ? `Expected ${expected}, but the count cannot be trusted: ${missing.map(({ detail }) => detail).join("; ")}.`
      : `Expected ${expected}, got ${explanation.count}.`;
    return { ...explanation, expected, message: failureMessage(verdict, explanation.trace, explanation.limits, undefined), ok };
  }

  static fromJSON(store: Store, json: string | QueryJson | readonly unknown[], observer?: (evaluation: Evaluation) => void): Query {
    return new Query(store, parseQuery(json), observer);
  }
}
