import type { ConsumerRelationKind } from "./schema";
export interface NamedFilter {
    readonly name?: string;
}
export interface PackagesArg {
    readonly kind?: string;
    readonly name?: string;
    readonly glob?: string;
}
export interface ExtensionsArg {
    readonly kind?: string;
    readonly name?: string;
}
export interface RelationArg {
    readonly kind: ConsumerRelationKind;
    readonly role?: string;
}
export interface FilesArg {
    readonly glob?: string;
    readonly kind?: string;
    readonly crate?: string;
}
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
    readonly target?: {
        readonly name?: string;
        readonly file?: string;
    };
    readonly text?: string;
    readonly textIncludes?: string;
}
/** `typeOnly: false` keeps runtime imports only; `typeOnly: true` keeps only explicit type-only ones. */
export interface ImportsArg {
    readonly external?: boolean;
    readonly typeOnly?: boolean;
}
export interface DependenciesArg {
    readonly external?: boolean;
}
export interface WhereArg {
    readonly attrs?: Readonly<Record<string, string | number | boolean>>;
    readonly modulePathPrefix?: string;
}
export type JoinArg = "head-file" | "declaration";
export interface OrderByArg {
    readonly attr: string;
    readonly direction: "asc" | "desc";
}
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
export type Step = {
    [N in StepName]: [StepArgs[N]] extends [never] ? readonly [N] : readonly [N] | readonly [N, StepArgs[N]];
}[StepName];
export interface QueryJson {
    readonly v: 1;
    readonly steps: readonly Step[];
}
/** Checks one step's name, argument and position, and returns its canonical form. */
export declare const checkStep: (raw: unknown, index: number) => Step;
export declare const parseQuery: (input: string | QueryJson | readonly unknown[]) => readonly Step[];
export declare const queryJson: (steps: readonly Step[]) => QueryJson;
export declare const serialiseQuery: (steps: readonly Step[]) => string;
/** `declarations({"kind":"function"})`: how a step reads in a trace. */
export declare const labelOf: (step: Step) => string;
export {};
