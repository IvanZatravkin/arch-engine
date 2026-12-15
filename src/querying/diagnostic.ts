/** Purpose: Own the engine's WHAT/WHY/HOW failure text, both writing and reading it, in generic terms. */

/** One failure's three parts, each a single line. */
export interface Diagnosis {
  readonly what: string;
  readonly why: string;
  readonly how: string;
}

const labelledLines = /^WHAT: (.*)\nWHY: (.*)\nHOW: (.*)$/u;

/** Formats a failure as three labelled lines: `WHAT: …\nWHY: …\nHOW: …`. */
export const diagnosticMessage = (what: string, why: string, how: string): string =>
  `WHAT: ${what}\nWHY: ${why}\nHOW: ${how}`;

/** Reads the parts back from text written by `diagnosticMessage`; returns undefined for any other text. */
export const parseDiagnostic = (message: string): Diagnosis | undefined => {
  const parts = labelledLines.exec(message);
  return parts === null ? undefined : { what: parts[1], why: parts[2], how: parts[3] };
};

/**
 * Creates the engine's failure: a plain `Error` whose message is `diagnosticMessage(what, why, how)` in generic engine
 * terms. A project caller can read it back with `parseDiagnostic` to add its own context instead of nesting it.
 */
export const diagnosticError = (what: string, why: string, how: string): Error =>
  new Error(diagnosticMessage(what, why, how));

/** Creates the failure a query factory throws when its `id` is blank. */
export const blankQueryIdError = (query: string): Error => diagnosticError(
  `${query} query id is blank.`,
  "The id keys this query's facts in the fact catalog, so a blank id cannot be read back.",
  "Pass a non-blank id that is unique within ArchitectureConfig.queries.",
);

/** The strict-mode manifest failure. It stays a `SyntaxError` for callers that catch the parser's class. */
export const manifestParseError = (filePath: string, detail: string) => Object.assign(new SyntaxError(diagnosticMessage(
  `${filePath} is not valid JSON: ${detail.replace(/\s*\n\s*/gu, " ")}`,
  "Declared dependencies come from this manifest, so imports cannot be classified without it.",
  `Correct the JSON syntax in ${filePath}.`,
)), { filePath, kind: "parse-error" as const });
