/** Purpose: Fail a query with the count after every step, where the matches are and what the run could not see. */
import type { Limit, StepCount } from "./schema";
export type QueryErrorCode = "none" | "several" | "not-collected" | "invalid-step";
/** One line per step: its label, its count and, up to ten places, where the results are. */
export declare const formatTrace: (trace: readonly StepCount[]) => string;
/** What an empty step finds without the narrowing before it. */
export declare const relaxedText: (step: StepCount) => string;
export declare const limitText: (limit: Limit) => string;
export declare class QueryError extends Error {
    readonly code: QueryErrorCode;
    readonly trace: readonly StepCount[];
    readonly places: readonly string[];
    readonly limits: readonly Limit[];
    readonly hint?: string | undefined;
    constructor(code: QueryErrorCode, message: string, trace?: readonly StepCount[], places?: readonly string[], limits?: readonly Limit[], hint?: string | undefined);
    toJSON(): {
        code: QueryErrorCode;
        hint: string | undefined;
        limits: readonly Limit[];
        message: string;
        places: readonly string[];
        trace: readonly StepCount[];
    };
}
/** The message `.one()` and `.expect()` fail with: the verdict, every step's count, then the limits and a hint. */
export declare const failureMessage: (verdict: string, trace: readonly StepCount[], limits: readonly Limit[], hint: string | undefined) => string;
