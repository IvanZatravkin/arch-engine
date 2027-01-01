"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Query = exports.blockingLimits = void 0;
/** Purpose: The builder an agent, a rule or a stored anchor runs: steps in, an entity, a result, an explanation or a verdict out. */
const evaluate_1 = require("./evaluate");
const errors_1 = require("./errors");
const schema_1 = require("./schema");
const steps_1 = require("./steps");
const hintFor = (step) => {
    switch (step?.[0]) {
        case "declarations": return "Narrow with files(...) or qualifiedName.";
        case "sites": return "Narrow with a target, text, or the declarations(...) that hold the sites.";
        case "files": return "Narrow the glob, or add a kind.";
        default: return "Narrow with files(...) or where({attrs}).";
    }
};
const EXTENSION_RELATIONS = new Set(["extension-link", "exposes", "entry-module", "style-origin"]);
const FILTER_STEPS = new Set(["where", "provider", "orderBy", "limit"]);
const canProduceImportSites = (step) => step?.[0] === "sites" &&
    (step[1]?.kind === undefined || step[1]?.kind === "import" || step[1]?.kind === "use");
const checksUseResolution = (steps) => steps.some((step, index) => {
    const [name, arg] = step;
    const relation = arg;
    const producer = name === "targets"
        ? steps.slice(0, index).reverse().find(([previous]) => !FILTER_STEPS.has(previous))
        : undefined;
    return name === "imports" || name === "importedBy" || name === "reachable" ||
        (name === "targets" && (relation?.kind === "imports" || relation?.kind === "re-exports" ||
            (relation?.kind === undefined && canProduceImportSites(producer)))) ||
        (name === "sources" && (relation?.kind === undefined || !EXTENSION_RELATIONS.has(relation.kind)));
});
const blockingLimits = (steps, limits) => {
    const resolution = checksUseResolution(steps);
    return limits.filter(({ kind }) => kind === "not-collected" || kind === "uncaptured" || kind === "parse-error" || kind === "unresolved-call" ||
        ((kind === "unresolved-use" || kind === "unresolved-import") && resolution));
};
exports.blockingLimits = blockingLimits;
class Query {
    store;
    steps;
    observer;
    /** `observer` sees every evaluation this query and the ones built from it run. */
    constructor(store, steps = [], observer) {
        this.store = store;
        this.steps = steps;
        this.observer = observer;
    }
    step(...raw) {
        return new Query(this.store, [...this.steps, (0, steps_1.checkStep)(raw[1] === undefined ? [raw[0]] : raw, this.steps.length)], this.observer);
    }
    files(arg) { return this.step("files", arg); }
    /** Existing non-code files, captured or not. Opens a query. */
    repositoryFiles(glob) { return this.step("repositoryFiles", glob); }
    packages(arg) { return this.step("packages", arg); }
    declarations(arg) { return this.step("declarations", arg); }
    extensions(arg) { return this.step("extensions", arg); }
    members(arg) { return this.step("members", arg); }
    sites(arg) { return this.step("sites", arg); }
    targets(arg) { return this.step("targets", arg); }
    sources(arg) { return this.step("sources", arg); }
    imports(arg) { return this.step("imports", arg); }
    importedBy(arg) { return this.step("importedBy", arg); }
    /** Modules reached through imports and re-exports at any depth. */
    reachable(arg) { return this.step("reachable", arg); }
    heritage(kind) { return this.step("heritage", kind); }
    container() { return this.step("container"); }
    dependencies(arg) { return this.step("dependencies", arg); }
    where(arg) { return this.step("where", arg); }
    provider(name) { return this.step("provider", name); }
    toJSON() { return (0, steps_1.queryJson)(this.steps); }
    toString() { return (0, steps_1.serialiseQuery)(this.steps); }
    run() {
        if (this.steps.length === 0)
            throw new errors_1.QueryError("invalid-step", "A query needs at least one step.");
        const evaluation = (0, evaluate_1.evaluate)(this.store, this.steps);
        this.observer?.(evaluation);
        return evaluation;
    }
    explanationOf({ items, limits, trace }) {
        const { dependencyTypes, snapshot } = this.store.provenance;
        return { count: items.length, dependencyTypes, limits, snapshot, trace, v: 1 };
    }
    resultOf(evaluation) {
        const { dependencyTypes, snapshot } = this.store.provenance;
        return { dependencyTypes, items: evaluation.items, limits: evaluation.limits, snapshot, trace: evaluation.trace, v: 1 };
    }
    all() { return this.resultOf(this.run()); }
    explain() { return this.explanationOf(this.run()); }
    /** The result and everything the steps looked at on the way, from one evaluation. */
    inspect() {
        const evaluation = this.run();
        return { result: this.resultOf(evaluation), touched: evaluation.touched,
            ...(evaluation.selection === undefined ? {} : { selection: evaluation.selection }) };
    }
    /** The result with its single entity, or a `QueryError` saying why there is not exactly one. */
    oneResult() {
        const evaluation = this.run();
        const { items, limits, trace } = evaluation;
        const missing = (0, exports.blockingLimits)(this.steps, limits);
        const places = items.slice(0, schema_1.MAX_PLACES).map(({ location }) => (0, schema_1.placeOf)(location));
        const fail = (code, verdict, hint) => {
            throw new errors_1.QueryError(code, (0, errors_1.failureMessage)(verdict, trace, limits, hint), trace, places, limits, hint);
        };
        if (missing.length > 0) {
            return fail("not-collected", `Cannot certify a single result: ${missing.map(({ detail }) => detail).join("; ")}.`);
        }
        if (items.length === 0) {
            const empty = trace.find(({ count }) => count === 0);
            return fail("none", `Expected one result, got 0: step ${empty?.step} ${empty?.label} found nothing.`);
        }
        if (items.length > 1) {
            return fail("several", `Expected one result, got ${items.length} after step ${trace.length} of ${trace.length}.`, hintFor(this.steps.at(-1)));
        }
        return this.resultOf(evaluation);
    }
    one() { return this.oneResult().items[0]; }
    expect(expected) {
        const explanation = this.explanationOf(this.run());
        const missing = (0, exports.blockingLimits)(this.steps, explanation.limits);
        const ok = explanation.count === expected && missing.length === 0;
        const verdict = missing.length > 0
            ? `Expected ${expected}, but the count cannot be trusted: ${missing.map(({ detail }) => detail).join("; ")}.`
            : `Expected ${expected}, got ${explanation.count}.`;
        return { ...explanation, expected, message: (0, errors_1.failureMessage)(verdict, explanation.trace, explanation.limits, undefined), ok };
    }
    static fromJSON(store, json, observer) {
        return new Query(store, (0, steps_1.parseQuery)(json), observer);
    }
}
exports.Query = Query;
