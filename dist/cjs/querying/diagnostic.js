"use strict";
/** Purpose: Own the engine's WHAT/WHY/HOW failure text, both writing and reading it, in generic terms. */
Object.defineProperty(exports, "__esModule", { value: true });
exports.manifestParseError = exports.blankQueryIdError = exports.diagnosticError = exports.parseDiagnostic = exports.diagnosticMessage = void 0;
const labelledLines = /^WHAT: (.*)\nWHY: (.*)\nHOW: (.*)$/u;
/** Formats a failure as three labelled lines: `WHAT: …\nWHY: …\nHOW: …`. */
const diagnosticMessage = (what, why, how) => `WHAT: ${what}\nWHY: ${why}\nHOW: ${how}`;
exports.diagnosticMessage = diagnosticMessage;
/** Reads the parts back from text written by `diagnosticMessage`; returns undefined for any other text. */
const parseDiagnostic = (message) => {
    const parts = labelledLines.exec(message);
    return parts === null ? undefined : { what: parts[1], why: parts[2], how: parts[3] };
};
exports.parseDiagnostic = parseDiagnostic;
/**
 * Creates the engine's failure: a plain `Error` whose message is `diagnosticMessage(what, why, how)` in generic engine
 * terms. A project caller can read it back with `parseDiagnostic` to add its own context instead of nesting it.
 */
const diagnosticError = (what, why, how) => new Error((0, exports.diagnosticMessage)(what, why, how));
exports.diagnosticError = diagnosticError;
/** Creates the failure a query factory throws when its `id` is blank. */
const blankQueryIdError = (query) => (0, exports.diagnosticError)(`${query} query id is blank.`, "The id keys this query's facts in the fact catalog, so a blank id cannot be read back.", "Pass a non-blank id that is unique within ArchitectureConfig.queries.");
exports.blankQueryIdError = blankQueryIdError;
/** The strict-mode manifest failure. It stays a `SyntaxError` for callers that catch the parser's class. */
const manifestParseError = (filePath, detail) => Object.assign(new SyntaxError((0, exports.diagnosticMessage)(`${filePath} is not valid JSON: ${detail.replace(/\s*\n\s*/gu, " ")}`, "Declared dependencies come from this manifest, so imports cannot be classified without it.", `Correct the JSON syntax in ${filePath}.`)), { filePath, kind: "parse-error" });
exports.manifestParseError = manifestParseError;
