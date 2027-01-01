/** Purpose: Own the step list: its types, validation and canonical JSON. Builder, command and stored anchors all go through here. */
import { QueryError } from "./errors";
import type { ConsumerRelationKind } from "./schema";

export interface NamedFilter { readonly name?: string }
export interface PackagesArg { readonly kind?: string; readonly name?: string; readonly glob?: string }
export interface ExtensionsArg { readonly kind?: string; readonly name?: string }
export interface RelationArg { readonly kind: ConsumerRelationKind; readonly role?: string }
export interface FilesArg { readonly glob?: string; readonly kind?: string; readonly crate?: string }
/**
 * `kind` is the declaration kind the collector reports. `"function"` means function declarations: `export const f = () => …`
 * is a `variable`, and arrow functions nested in other code are not collected, so query those as `"variable"` or through their sites.
 */
export interface DeclarationsArg {
  readonly kind?: string;
  readonly name?: string;
  readonly qualifiedName?: string;
  readonly exported?: boolean;
}
export interface SitesArg {
  readonly kind?: string;
  readonly target?: { readonly name?: string; readonly file?: string };
  readonly text?: string;
  readonly textIncludes?: string;
}
/** `typeOnly: false` keeps runtime imports only; `typeOnly: true` keeps only explicit type-only ones. */
export interface ImportsArg { readonly external?: boolean; readonly typeOnly?: boolean }
export interface DependenciesArg { readonly external?: boolean }
export interface WhereArg { readonly attrs?: Readonly<Record<string, string | number | boolean>>; readonly modulePathPrefix?: string }
export type JoinArg = "head-file" | "declaration";
export interface OrderByArg { readonly attr: string; readonly direction: "asc" | "desc" }
export type LimitArg = number;

interface StepArgs {
  files: string | readonly string[] | FilesArg;
  repositoryFiles: string;
  declarations: DeclarationsArg;
  packages: PackagesArg;
  extensions: ExtensionsArg;
  members: NamedFilter;
  sites: SitesArg;
  targets: RelationArg;
  sources: RelationArg;
  imports: ImportsArg;
  importedBy: ImportsArg;
  reachable: ImportsArg;
  heritage: "extends" | "implements";
  container: never;
  dependencies: DependenciesArg;
  where: WhereArg;
  provider: string;
  join: JoinArg;
  orderBy: OrderByArg;
  limit: LimitArg;
}

export type StepName = keyof StepArgs;
export type Step = { [N in StepName]: [StepArgs[N]] extends [never] ? readonly [N] : readonly [N] | readonly [N, StepArgs[N]] }[StepName];
export interface QueryJson { readonly v: 1; readonly steps: readonly Step[] }

type Check = (value: unknown) => boolean;
const text: Check = (value) => typeof value === "string";
const nonEmptyStrings: Check = (value) => Array.isArray(value) && value.length > 0 && value.every(text);
const flag: Check = (value) => typeof value === "boolean";
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const shape = (fields: Readonly<Record<string, Check>>): Check => (value) =>
  record(value) && Object.entries(value).every(([key, field]) => field === undefined || (key in fields && fields[key](field)));
const oneOf = (...options: readonly string[]): Check => (value) => typeof value === "string" && options.includes(value);
const scalars: Check = (value) => record(value) && Object.values(value).every((item) => ["string", "number", "boolean"].includes(typeof item));

/** `first`: "only" must open the query, "never" needs a set to work on, "any" works either way. */
const specs: Readonly<Record<StepName, { readonly first: "any" | "never" | "only"; readonly arg?: Check; readonly required?: true }>> = {
  files: { arg: (value) => text(value) || nonEmptyStrings(value) || shape({ crate: text, glob: text, kind: text })(value), first: "any" },
  repositoryFiles: { arg: text, first: "only" },
  packages: { arg: shape({ glob: text, kind: text, name: text }), first: "any" },
  declarations: { arg: shape({ exported: flag, kind: text, name: text, qualifiedName: text }), first: "any" },
  extensions: { arg: shape({ kind: text, name: text }), first: "any" },
  members: { arg: shape({ name: text }), first: "any" },
  sites: { arg: shape({ kind: text, target: shape({ file: text, name: text }), text, textIncludes: text }), first: "any" },
  targets: { arg: shape({ kind: oneOf("calls", "jsx", "entry-module", "exposes", "style-origin", "imports", "re-exports", "extension-link"), role: text }), first: "never" },
  sources: { arg: shape({ kind: oneOf("calls", "jsx", "entry-module", "exposes", "style-origin", "imports", "re-exports", "extension-link"), role: text }), first: "never" },
  imports: { arg: shape({ external: flag, typeOnly: flag }), first: "never" },
  importedBy: { arg: shape({ external: flag, typeOnly: flag }), first: "never" },
  reachable: { arg: shape({ external: flag, typeOnly: flag }), first: "never" },
  heritage: { arg: oneOf("extends", "implements"), first: "never", required: true },
  container: { first: "never" },
  dependencies: { arg: shape({ external: flag }), first: "never" },
  where: { arg: (value) => shape({ attrs: scalars, modulePathPrefix: text })(value) &&
    ((value as WhereArg).attrs !== undefined || (value as WhereArg).modulePathPrefix !== undefined), first: "never", required: true },
  provider: { arg: text, first: "never", required: true },
  join: { arg: oneOf("declaration", "head-file"), first: "never", required: true },
  orderBy: { arg: (value) => record(value) && shape({ attr: text, direction: oneOf("asc", "desc") })(value) &&
    typeof value.attr === "string" && value.attr.trim() !== "" && value.direction !== undefined, first: "never", required: true },
  limit: { arg: (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0, first: "never", required: true },
};

const invalid = (detail: string): QueryError => new QueryError("invalid-step", detail);

/** Sorted keys, no undefined values and no empty argument, so equal queries serialise equally. */
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (!record(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().filter((key) => value[key] !== undefined)
    .map((key) => [key, canonical(value[key])]));
};

/** Checks one step's name, argument and position, and returns its canonical form. */
export const checkStep = (raw: unknown, index: number): Step => {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 2 || typeof raw[0] !== "string") {
    throw invalid(`Step ${index + 1} must be [name] or [name, argument].`);
  }
  const [name, arg] = raw as [string, unknown];
  if (!Object.hasOwn(specs, name)) throw invalid(`Step ${index + 1}: unknown step "${name}".`);
  const spec = specs[name as StepName];
  if (arg === undefined && raw.length === 2) throw invalid(`Step ${index + 1} (${name}): argument is undefined.`);
  if (arg === undefined && spec.required) throw invalid(`Step ${index + 1} (${name}) needs an argument.`);
  if (arg !== undefined && (spec.arg === undefined || !spec.arg(arg))) throw invalid(`Step ${index + 1} (${name}): bad argument ${JSON.stringify(arg)}.`);
  if (arg !== undefined && (name === "targets" || name === "sources")) {
    const relation = arg as RelationArg;
    if (relation.role !== undefined && (relation.kind !== "extension-link" || relation.role.trim().length === 0)) {
      throw invalid(`Step ${index + 1} (${name}): role requires a nonempty extension-link role.`);
    }
  }
  if (name === "where" && (arg as WhereArg).modulePathPrefix?.trim() === "") {
    throw invalid(`Step ${index + 1} (where): modulePathPrefix must be nonempty.`);
  }
  if (spec.first === "only" && index > 0) throw invalid(`Step ${index + 1} (${name}) can only open a query.`);
  if (spec.first === "never" && index === 0) throw invalid(`Step 1 (${name}) works on a result set, so it cannot open a query.`);
  const normalised = canonical(arg);
  const empty = record(normalised) && Object.keys(normalised).length === 0;
  return (normalised === undefined || empty ? [name] : [name, normalised]) as Step;
};

export const parseQuery = (input: string | QueryJson | readonly unknown[]): readonly Step[] => {
  let value: unknown = input;
  if (typeof input === "string") {
    try {
      value = JSON.parse(input);
    } catch (error) {
      throw invalid(`Steps are not valid JSON: ${(error as Error).message}`);
    }
  }
  const steps = Array.isArray(value) ? value : record(value) && value.v === 1 ? value.steps : undefined;
  if (!Array.isArray(steps) || steps.length === 0) throw invalid("A query is {\"v\":1,\"steps\":[…]} with at least one step.");
  return steps.map(checkStep);
};

export const queryJson = (steps: readonly Step[]): QueryJson => ({ v: 1, steps });

export const serialiseQuery = (steps: readonly Step[]): string => JSON.stringify(queryJson(steps));

/** `declarations({"kind":"function"})`: how a step reads in a trace. */
export const labelOf = (step: Step): string => `${step[0]}(${step.length === 2 ? JSON.stringify(step[1]) : ""})`;
