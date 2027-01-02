import type { QueryBuilder, Recipe } from './builder.mjs';

export type HistoryMode = 'landings' | 'direct';
export type TableKey = 'file' | 'symbol' | 'commit';
export type TableValue = string | number | boolean | null;
export type DataTable = {
    name: string;
    key: TableKey;
    revision: string;
    date: string;
    origin: string;
    rows: Array<{ key: string; values: Record<string, TableValue> }>;
};
export type BuildInput = {
    name: string;
    files: string[];
    root: string;
    folder?: string;
    revision: string;
};
export type CoverageInput = {
    path: string;
    root: string;
    revision: string;
};
/** A revision, the staged content, or the working files. No Git ref may contain ':'. */
export type Head = string | ':staged' | ':working';
export type State = { kind: 'commit' | 'staged' | 'working'; head: string | null };
export type Capture = {
    repo: string;
    head: Head;
    base?: string;
    inputs?: string;
    project?: string;
    historyLimit?: number;
    historyMode?: HistoryMode;
    maxCommitFiles?: number;
    tables?: DataTable[];
    llvmCov?: CoverageInput;
    jest?: CoverageInput;
    pythonCoverage?: CoverageInput;
    pythonProfile?: CoverageInput;
    builds?: BuildInput[];
    tagDimensions?: string[];
    /** Globs relative to the repository whose text the reply returns, from the same state. */
    texts?: string[];
    /** A commit; the reply then names the files renamed since it. */
    renamesFrom?: string;
};
export type Question = { id: string; query: QueryBuilder | Recipe; use?: 'search' };
export type Location = { file: string; line?: number; column?: number; endLine?: number; endColumn?: number };
export type LinkAttrs = { target: string | null; external: boolean; typeOnly: boolean; namesOnlyTypes: boolean };
export type ImportGapReason = 'outside-package' | 'local-missing' | 'computed' | 'uncaptured' | 'unknown';
export type Limit = {
    provider?: string;
    kind: string;
    detail: string;
    location?: Location;
    targetFile?: string;
    typeOnly?: boolean;
    specifier?: string;
    reason?: string;
};
export type ImportGap = Omit<Limit, 'kind' | 'location' | 'typeOnly' | 'specifier' | 'reason'> & {
    kind: 'unresolved-import' | 'uncaptured';
    location: Location & { line: number; column: number };
    typeOnly: boolean;
    specifier: string;
    reason: ImportGapReason;
};
export type ValueGap = Limit & {
    kind: 'value-export' | 'list-entry';
    location: Location & { line: number; column: number };
};
export type ValueAttrs = {
    identity?: string;
    declaration?: Location;
    match?: 'annotation' | 'satisfies' | 'inferred' | 'other' | 'unknown';
    index?: number;
    key?: string;
};
type ItemAttrs = Partial<LinkAttrs> & ValueAttrs & Record<string, unknown>;
export interface Answer {
    id: string;
    counts: number[];
    items: Array<{
        id: string;
        kind: string;
        provider: string;
        location: Location;
        name?: string;
        subkind?: string;
        attrs?: ItemAttrs;
        [field: string]: unknown;
    }>;
    limits: Limit[];
    unmeasured: Array<{ step: number; provider: string; family: string | null; name: string; ids: string[] }>;
    /** What an answer about callers or users of Rust code rests on. It is no limit. */
    basis?: string;
}
export type RuleStatus = 'violation' | 'unknown' | 'clean';
export type RuleResult = {
    status: RuleStatus;
    why: string;
    repair: string;
    results: Answer[];
    projectGaps: string[];
    setAside: Array<{ reason: string; count: number }>;
};
export declare function rule(
    results: readonly Answer[],
    decide: (results: Answer[]) => boolean,
    why: string,
    repair: string,
    projectGaps?: readonly string[],
    setAside?: (gap: ImportGap | ValueGap) => string | undefined,
): RuleResult;
export type Reply = {
    version: 'batch-1';
    build: string;
    reading?: 'new' | 'stored';
    /** The commit id, or the tree id of a staged or working state. */
    snapshot: string;
    /** `head` is null before the first commit. */
    state: State;
    /** Present when `texts` was asked; null means listed but not readable. */
    texts?: Record<string, string | null>;
    /** Present when `renamesFrom` was given: new path to old path. */
    renames?: Record<string, string>;
    plan: 'inventory' | 'imports' | 'values' | 'full';
    planReason?: string;
    results: Answer[];
    errors: [];
    exit: 0;
};
export type RunOptions = { binary?: string; build?: string };
export declare function run(capture: Capture, questions: readonly Question[], options?: RunOptions): Promise<Reply>;
