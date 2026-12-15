"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.failureMessage = exports.QueryError = exports.limitText = exports.relaxedText = exports.formatTrace = void 0;
const countOf = (step) => `${step.step} ${step.label}   ${step.count}`;
/** One line per step: its label, its count and, up to ten places, where the results are. */
const formatTrace = (trace) => trace.map((step) => {
    const where = step.places.length === 0 ? "" : `   ${step.places.join(", ")}`;
    const relaxed = step.relaxed === undefined ? "" : (0, exports.relaxedText)(step);
    return `  ${countOf(step)}${where}${relaxed}`;
}).join("\n");
exports.formatTrace = formatTrace;
/** What an empty step finds without the narrowing before it. */
const relaxedText = (step) => {
    const { relaxed } = step;
    if (relaxed === undefined)
        return "";
    const elsewhere = relaxed.count === 0
        ? "none anywhere else either"
        : `${relaxed.count} found elsewhere: ${relaxed.places.join(", ")}`;
    return `\n    ${step.label}: 0 in the ${relaxed.selected} selected; ${elsewhere}`;
};
exports.relaxedText = relaxedText;
const limitText = (limit) => {
    const at = limit.location === undefined ? "" : ` ${limit.location.file}${limit.location.line === undefined ? "" : `:${limit.location.line}`}`;
    return `  limit ${limit.kind}${limit.provider === undefined ? "" : ` (${limit.provider})`}${at}: ${limit.detail}`;
};
exports.limitText = limitText;
class QueryError extends Error {
    code;
    trace;
    places;
    limits;
    hint;
    constructor(code, message, trace = [], places = [], limits = [], hint) {
        super(message);
        this.code = code;
        this.trace = trace;
        this.places = places;
        this.limits = limits;
        this.hint = hint;
        this.name = "QueryError";
    }
    toJSON() {
        return { code: this.code, hint: this.hint, limits: this.limits, message: this.message, places: this.places, trace: this.trace };
    }
}
exports.QueryError = QueryError;
/** The message `.one()` and `.expect()` fail with: the verdict, every step's count, then the limits and a hint. */
const failureMessage = (verdict, trace, limits, hint) => [verdict, (0, exports.formatTrace)(trace), ...limits.map(exports.limitText), ...(hint === undefined ? [] : [hint])].join("\n");
exports.failureMessage = failureMessage;
