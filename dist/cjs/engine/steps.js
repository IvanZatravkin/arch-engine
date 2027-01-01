"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.labelOf = exports.serialiseQuery = exports.queryJson = exports.parseQuery = exports.checkStep = void 0;
/** Purpose: Own the step list: its types, validation and canonical JSON. Builder, command and stored anchors all go through here. */
const errors_1 = require("./errors");
const text = (value) => typeof value === "string";
const nonEmptyStrings = (value) => Array.isArray(value) && value.length > 0 && value.every(text);
const flag = (value) => typeof value === "boolean";
const record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const shape = (fields) => (value) => record(value) && Object.entries(value).every(([key, field]) => field === undefined || (key in fields && fields[key](field)));
const oneOf = (...options) => (value) => typeof value === "string" && options.includes(value);
const scalars = (value) => record(value) && Object.values(value).every((item) => ["string", "number", "boolean"].includes(typeof item));
/** `first`: "only" must open the query, "never" needs a set to work on, "any" works either way. */
const specs = {
    files: { arg: (value) => text(value) || nonEmptyStrings(value) || shape({ crate: text, glob: text, kind: text })(value), first: "any" },
    repositoryFiles: { arg: text, first: "only" },
    packages: { arg: shape({ glob: text, kind: text, name: text }), first: "any" },
    declarations: { arg: shape({ exported: flag, kind: text, name: text, qualifiedName: text }), first: "any" },
    extensions: { arg: shape({ kind: text, name: text }), first: "any" },
    members: { arg: shape({ name: text }), first: "any" },
    sites: { arg: shape({ kind: text, target: shape({ file: text, name: text }), text, textIncludes: text }), first: "any" },
    targets: { arg: shape({ kind: oneOf("calls", "jsx", "entry-module", "exposes", "style-origin", "imports", "re-exports", "extension-link"), role: text }), first: "never" },
    sources: { arg: shape({ kind: oneOf("calls", "jsx", "entry-module", "exposes", "style-origin", "imports", "re-exports", "extension-link"), role: text }), first: "never" },
    imports: { arg: shape({ external: flag, typeOnly: flag }), first: "never" },
    importedBy: { arg: shape({ external: flag, typeOnly: flag }), first: "never" },
    reachable: { arg: shape({ external: flag, typeOnly: flag }), first: "never" },
    heritage: { arg: oneOf("extends", "implements"), first: "never", required: true },
    container: { first: "never" },
    dependencies: { arg: shape({ external: flag }), first: "never" },
    where: { arg: (value) => shape({ attrs: scalars, modulePathPrefix: text })(value) &&
            (value.attrs !== undefined || value.modulePathPrefix !== undefined), first: "never", required: true },
    provider: { arg: text, first: "never", required: true },
    join: { arg: oneOf("declaration", "head-file"), first: "never", required: true },
    orderBy: { arg: (value) => record(value) && shape({ attr: text, direction: oneOf("asc", "desc") })(value) &&
            typeof value.attr === "string" && value.attr.trim() !== "" && value.direction !== undefined, first: "never", required: true },
    limit: { arg: (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0, first: "never", required: true },
};
const invalid = (detail) => new errors_1.QueryError("invalid-step", detail);
/** Sorted keys, no undefined values and no empty argument, so equal queries serialise equally. */
const canonical = (value) => {
    if (Array.isArray(value))
        return value.map(canonical);
    if (!record(value))
        return value;
    return Object.fromEntries(Object.keys(value).sort().filter((key) => value[key] !== undefined)
        .map((key) => [key, canonical(value[key])]));
};
/** Checks one step's name, argument and position, and returns its canonical form. */
const checkStep = (raw, index) => {
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > 2 || typeof raw[0] !== "string") {
        throw invalid(`Step ${index + 1} must be [name] or [name, argument].`);
    }
    const [name, arg] = raw;
    if (!Object.hasOwn(specs, name))
        throw invalid(`Step ${index + 1}: unknown step "${name}".`);
    const spec = specs[name];
    if (arg === undefined && raw.length === 2)
        throw invalid(`Step ${index + 1} (${name}): argument is undefined.`);
    if (arg === undefined && spec.required)
        throw invalid(`Step ${index + 1} (${name}) needs an argument.`);
    if (arg !== undefined && (spec.arg === undefined || !spec.arg(arg)))
        throw invalid(`Step ${index + 1} (${name}): bad argument ${JSON.stringify(arg)}.`);
    if (arg !== undefined && (name === "targets" || name === "sources")) {
        const relation = arg;
        if (relation.role !== undefined && (relation.kind !== "extension-link" || relation.role.trim().length === 0)) {
            throw invalid(`Step ${index + 1} (${name}): role requires a nonempty extension-link role.`);
        }
    }
    if (name === "where" && arg.modulePathPrefix?.trim() === "") {
        throw invalid(`Step ${index + 1} (where): modulePathPrefix must be nonempty.`);
    }
    if (spec.first === "only" && index > 0)
        throw invalid(`Step ${index + 1} (${name}) can only open a query.`);
    if (spec.first === "never" && index === 0)
        throw invalid(`Step 1 (${name}) works on a result set, so it cannot open a query.`);
    const normalised = canonical(arg);
    const empty = record(normalised) && Object.keys(normalised).length === 0;
    return (normalised === undefined || empty ? [name] : [name, normalised]);
};
exports.checkStep = checkStep;
const parseQuery = (input) => {
    let value = input;
    if (typeof input === "string") {
        try {
            value = JSON.parse(input);
        }
        catch (error) {
            throw invalid(`Steps are not valid JSON: ${error.message}`);
        }
    }
    const steps = Array.isArray(value) ? value : record(value) && value.v === 1 ? value.steps : undefined;
    if (!Array.isArray(steps) || steps.length === 0)
        throw invalid("A query is {\"v\":1,\"steps\":[…]} with at least one step.");
    return steps.map(exports.checkStep);
};
exports.parseQuery = parseQuery;
const queryJson = (steps) => ({ v: 1, steps });
exports.queryJson = queryJson;
const serialiseQuery = (steps) => JSON.stringify((0, exports.queryJson)(steps));
exports.serialiseQuery = serialiseQuery;
/** `declarations({"kind":"function"})`: how a step reads in a trace. */
const labelOf = (step) => `${step[0]}(${step.length === 2 ? JSON.stringify(step[1]) : ""})`;
exports.labelOf = labelOf;
