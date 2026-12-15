/** Purpose: Own the engine's WHAT/WHY/HOW failure text, both writing and reading it, in generic terms. */
/** One failure's three parts, each a single line. */
export interface Diagnosis {
    readonly what: string;
    readonly why: string;
    readonly how: string;
}
/** Formats a failure as three labelled lines: `WHAT: …\nWHY: …\nHOW: …`. */
export declare const diagnosticMessage: (what: string, why: string, how: string) => string;
/** Reads the parts back from text written by `diagnosticMessage`; returns undefined for any other text. */
export declare const parseDiagnostic: (message: string) => Diagnosis | undefined;
/**
 * Creates the engine's failure: a plain `Error` whose message is `diagnosticMessage(what, why, how)` in generic engine
 * terms. A project caller can read it back with `parseDiagnostic` to add its own context instead of nesting it.
 */
export declare const diagnosticError: (what: string, why: string, how: string) => Error;
/** Creates the failure a query factory throws when its `id` is blank. */
export declare const blankQueryIdError: (query: string) => Error;
/** The strict-mode manifest failure. It stays a `SyntaxError` for callers that catch the parser's class. */
export declare const manifestParseError: (filePath: string, detail: string) => SyntaxError & {
    filePath: string;
    kind: "parse-error";
};
