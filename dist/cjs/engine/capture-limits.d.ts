import type { Limit } from "./schema";
import type { Step } from "./steps";
import type { Store } from "./store";
export declare const couldContainMatchingSource: (store: Store, directory: string, provider: string, matches: (file: string) => boolean, queryGlob?: string) => boolean;
export declare const providerCouldMatchGlob: (store: Store, provider: string, glob: string) => boolean;
/** Matches snapshot paths belonging to a `files(...)` step's glob and crate filters (ignoring `kind`). */
export declare const filesStepMatcher: (store: Store, step: Extract<Step, readonly ["files", ...unknown[]]>) => ((file: string) => boolean);
/** Capture gaps that could change the answer to this step. */
export declare const captureLimitsForStep: (store: Store, step: Step, index: number, providers: readonly string[], families: readonly string[]) => Limit[];
/** Capture and repository inventory gaps relevant to the evaluated scope. */
export declare const isRelevantUncaptured: (store: Store, limit: Limit, touched: ReadonlySet<string>, scope: ReadonlySet<string>) => boolean;
export declare const repositoryInventoryLimits: (store: Store, step: Step) => Limit[];
