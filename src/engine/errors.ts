/** Purpose: Fail a query with the count after every step, where the matches are and what the run could not see. */
import type { Limit, StepCount } from "./schema";

export type QueryErrorCode = "none" | "several" | "not-collected" | "invalid-step";

const countOf = (step: StepCount): string => `${step.step} ${step.label}   ${step.count}`;

/** One line per step: its label, its count and, up to ten places, where the results are. */
export const formatTrace = (trace: readonly StepCount[]): string =>
  trace.map((step) => {
    const where = step.places.length === 0 ? "" : `   ${step.places.join(", ")}`;
    const relaxed = step.relaxed === undefined ? "" : relaxedText(step);
    return `  ${countOf(step)}${where}${relaxed}`;
  }).join("\n");

/** What an empty step finds without the narrowing before it. */
export const relaxedText = (step: StepCount): string => {
  const { relaxed } = step;
  if (relaxed === undefined) return "";
  const elsewhere = relaxed.count === 0
    ? "none anywhere else either"
    : `${relaxed.count} found elsewhere: ${relaxed.places.join(", ")}`;
  return `\n    ${step.label}: 0 in the ${relaxed.selected} selected; ${elsewhere}`;
};

export const limitText = (limit: Limit): string => {
  const at = limit.location === undefined ? "" : ` ${limit.location.file}${limit.location.line === undefined ? "" : `:${limit.location.line}`}`;
  return `  limit ${limit.kind}${limit.provider === undefined ? "" : ` (${limit.provider})`}${at}: ${limit.detail}`;
};

export class QueryError extends Error {
  constructor(
    readonly code: QueryErrorCode,
    message: string,
    readonly trace: readonly StepCount[] = [],
    readonly places: readonly string[] = [],
    readonly limits: readonly Limit[] = [],
    readonly hint?: string,
  ) {
    super(message);
    this.name = "QueryError";
  }

  toJSON() {
    return { code: this.code, hint: this.hint, limits: this.limits, message: this.message, places: this.places, trace: this.trace };
  }
}

/** The message `.one()` and `.expect()` fail with: the verdict, every step's count, then the limits and a hint. */
export const failureMessage = (verdict: string, trace: readonly StepCount[], limits: readonly Limit[], hint: string | undefined): string =>
  [verdict, formatTrace(trace), ...limits.map(limitText), ...(hint === undefined ? [] : [hint])].join("\n");
