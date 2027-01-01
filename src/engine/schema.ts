/** Purpose: Define what every query result is made of: entities, relations and the limits that qualify them. */
import type { SnapshotIdentity } from "../snapshot";

export type EntityKind = "package" | "module" | "declaration" | "member" | "site" | "file" | "extension";
export type SiteKind = "call" | "construct" | "reference" | "type-reference" | "import" | "use" | "literal" | "jsx" | "test-module"
  | "unsafe" | "lint-attribute" | "ignored-test" | "initializer";
export type RelationKind = "contains" | "imports" | "re-exports" | "calls" | "constructs" | "references"
  | "type-references" | "heritage" | "jsx" | "crate-dependency" | "value-flow"
  | "entry-module" | "exposes" | "style-origin" | "extension-link";

export type ConsumerRelationKind = "calls" | "jsx" | "entry-module" | "exposes" | "style-origin" | "imports" | "re-exports" | "extension-link";

/** Providers with syntactic refusals opt into query-time incompleteness by setting this reason on refused call relations. */
export type CallResolutionReason =
  | "dispatch"
  | "ambiguous"
  | "unresolved"
  | "external"
  | "builtin"
  | "dynamic"
  | "star-import"
  | "reassigned"
  | "conditional-import";

/** `endLine` and `endColumn` are 1-based; the column is the one after the last character. */
export interface Location {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly endLine?: number;
  readonly endColumn?: number;
}

export type AttrScalar = string | number | boolean;
export type AttrMap = Readonly<Record<string, AttrScalar>>;
export type AttrValue = AttrScalar | readonly string[] | AttrMap;
export type Attrs = Readonly<Record<string, AttrValue>>;

export interface Entity {
  /** Stable inside one snapshot: `provider:kind:file#qualifiedName@line:column`, so overloads differ. A site's kind is `site.subkind`. */
  readonly id: string;
  readonly kind: EntityKind;
  /** "function", "class", "call", "literal", a module role … */
  readonly subkind: string;
  readonly name?: string;
  readonly qualifiedName?: string;
  readonly exported?: boolean;
  /** A literal's text, or a site's written operand ("openPass"). */
  readonly text?: string;
  readonly location: Location;
  readonly provider: string;
  readonly certainty: "compiler" | "syntax";
  readonly attrs?: Attrs;
}

export interface Relation {
  readonly kind: RelationKind;
  readonly from: string;
  readonly to?: string;
  /** What the target is called when it is not an entity: the written text, or a package path. */
  readonly toText?: string;
  readonly resolved: boolean;
  readonly external?: boolean;
  readonly site?: string;
  readonly location: Location;
  readonly provider: string;
  readonly certainty: "compiler" | "syntax";
  readonly attrs?: Attrs;
}

export interface Limit {
  readonly kind: "not-collected" | "unresolved-import" | "unresolved-use" | "unresolved-call" | "uncaptured" | "dependency-types-off" | "parse-error";
  readonly provider?: string;
  readonly location?: { readonly file: string; readonly line?: number; readonly column?: number };
  readonly targetFile?: string;
  /** The omitted path names a directory rather than one source file. */
  readonly pathKind?: "file" | "directory" | "symlink";
  readonly typeOnly?: boolean;
  readonly relation?: "imports" | "symbols";
  /** Bare diagnostic from the underlying parser, when available. */
  readonly message?: string;
  readonly detail: string;
}

/** The query families and subjects whose completeness this limit changes. */
export interface LimitScope {
  readonly families: readonly string[];
  readonly subjects?: readonly string[];
  readonly paths?: readonly string[];
}

/** One step's outcome. `relaxed` is what an empty step finds without the narrowing before it. */
export interface StepCount {
  readonly step: number;
  readonly label: string;
  readonly count: number;
  /** Where the results are, to at most ten places. */
  readonly places: readonly string[];
  readonly relaxed?: { readonly count: number; readonly places: readonly string[]; readonly selected: string };
}

export interface Result<T> {
  readonly v: 1;
  readonly snapshot: SnapshotIdentity;
  readonly dependencyTypes: "installed" | "off";
  readonly items: readonly T[];
  readonly truncated?: number;
  /** Set when the host cut the limits to keep its output bounded. */
  readonly limitsTruncated?: number;
  readonly limits: readonly Limit[];
  readonly trace: readonly StepCount[];
}

/** What a query looked at: every entity a step selected and every relation a following step walked. */
export interface Touched {
  readonly entities: readonly Entity[];
  readonly relations: readonly Relation[];
}

export const MAX_PLACES = 10;

/** Relations carry no id; aliases, roles and import sites give shared-location edges separate identities. */
export const relationKey = ({ kind, from, to, toText, site, location, attrs }: Relation): string =>
  `${kind}:${from}>${to ?? toText ?? ""}@${location.file}:${location.line}:${location.column}` +
  (kind === "exposes" && typeof attrs?.exportedAs === "string" ? `:${attrs.exportedAs}` :
    kind === "extension-link" && typeof attrs?.role === "string" ? `:${attrs.role}` :
      (kind === "imports" || kind === "re-exports") && site !== undefined ? `:${site}` : "");

export const idOf = (provider: string, kind: string, file: string, qualifiedName: string, line: number, column: number): string =>
  `${provider}:${kind}:${file}#${qualifiedName}@${line}:${column}`;

/** A site has no qualified name; its kind is part of the id because a call and the reference inside it can start at the same place. */
export const siteIdOf = (provider: string, subkind: string, file: string, line: number, column: number, endLine?: number, endColumn?: number): string =>
  `${provider}:site.${subkind}:${file}#${line}:${column}:${endLine ?? line}:${endColumn ?? column}`;

export const placeOf = ({ file, line }: Location): string => `${file}:${line}`;
