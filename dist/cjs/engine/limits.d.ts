/** Purpose: Compute provider eligibility and query limits for each evaluation step and the final scope. */
import { type Step } from "./steps";
import type { Entity, Limit, Relation } from "./schema";
import type { Store } from "./store";
export declare const familyProviders: (step: Step) => readonly string[] | undefined;
/**
 * The providers whose facts a step can depend on: those of the set it works on; at the start, every provider, except
 * that a `files` glob only concerns providers with a source file it matches, so a failed Rust provider does not
 * disturb a query scoped to TypeScript paths.
 */
export declare const eligibleFor: (store: Store, step: Step, input: readonly Entity[] | undefined, previous: {
    readonly declarations: readonly string[];
    readonly providers: ReadonlySet<string>;
    readonly entityProviders: ReadonlySet<string>;
    readonly paths: ReadonlySet<string>;
}) => readonly string[];
interface StepSelection {
    readonly entityIds: ReadonlySet<string>;
    readonly paths: ReadonlySet<string>;
    readonly scoped: boolean;
    readonly declarations: readonly string[];
    readonly traversed: readonly Relation[];
}
/** Limits produced while evaluating one query step. */
export declare const stepLimits: (store: Store, step: Step, index: number, eligible: readonly string[], input: readonly Entity[] | undefined, output: readonly Entity[], selection: StepSelection) => Limit[];
/** Combines step limits with store limits relevant to the visited scope and touched providers. */
export declare const collectLimits: (store: Store, accumulated: readonly Limit[], scope: ReadonlySet<string>, touched: ReadonlySet<string>, reverseProviders?: ReadonlySet<string>) => Limit[];
export {};
